import type { Principal } from "@super-mcp/authorization";
import { Errors, prefixedId, type AppError } from "@super-mcp/core";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  assessFederation,
  FEDERATION_POLICY_VERSION,
  type ToolDefinition,
  type ToolRegistry,
} from "@super-mcp/registry";
import type { CredentialVault } from "@super-mcp/security";
import { z } from "zod";
import { assertFederationEndpoint, rejectCallOverrides } from "./endpoint.js";
import { classifyTool } from "./risk.js";
import { acceptProtocol } from "./mcp/adapter.js";
import { assertCallerArguments, assertOutputMatches, assertSchemaSafe, boundText, schemaHash, sha256 } from "./schema.js";
import type { FederationStore } from "./store.js";
import {
  FEDERATION_SOURCE,
  type FederationApproval,
  type FederationConnection,
  type FederationConnector,
  type FederationRisk,
  type FederationServerRecord,
  type FederationToolRecord,
  type TrustLevel,
} from "./types.js";

const TRUST_EDGES: Record<TrustLevel, readonly TrustLevel[]> = {
  UNTRUSTED: ["REVIEWED"],
  REVIEWED: ["TRUSTED"],
  TRUSTED: [],
};

export interface FederationAuditEvent {
  readonly organizationId: string;
  readonly actorId: string;
  readonly federationServerId?: string;
  readonly externalToolId?: string;
  readonly schemaHash?: string;
  readonly trust?: string;
  readonly risk?: string;
  readonly policy?: string;
  readonly approvalId?: string;
  readonly result: "SUCCESS" | "FAILURE";
  readonly outputHash?: string;
  readonly failureCode?: string;
  readonly timestamp: string;
}

export interface FederationServiceOptions {
  readonly store: FederationStore;
  readonly connector: FederationConnector;
  readonly registry?: ToolRegistry;
  readonly vault?: CredentialVault;
  readonly allowTrustedLocal?: boolean;
  readonly resolver?: (hostname: string) => Promise<string[]>;
  readonly autoEnableSafeReads?: boolean;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxCallsPerMinute?: number;
  readonly maxToolsPerServer?: number;
  readonly maxConcurrentConnections?: number;
  readonly allowLegacyProtocol?: boolean;
  readonly now?: () => Date;
}

export interface FederationMetrics {
  mcp_discovery_total: number;
  mcp_negotiation_total: number;
  mcp_tool_calls_total: number;
  mcp_failures_total: number;
  mcp_schema_drift_total: number;
  mcp_auth_failures_total: number;
  mcp_policy_blocks_total: number;
  mcp_approval_required_total: number;
  mcp_verification_failures_total: number;
}

const NATIVE_IDS = new Set<string>();

export class FederationService {
  readonly auditEvents: FederationAuditEvent[] = [];
  readonly metrics: FederationMetrics = {
    mcp_discovery_total: 0,
    mcp_negotiation_total: 0,
    mcp_tool_calls_total: 0,
    mcp_failures_total: 0,
    mcp_schema_drift_total: 0,
    mcp_auth_failures_total: 0,
    mcp_policy_blocks_total: 0,
    mcp_approval_required_total: 0,
    mcp_verification_failures_total: 0,
  };
  private readonly sessions = new Map<string, FederationConnection>();
  private readonly calls = new Map<string, number[]>();
  private readonly definitions = new Map<string, ToolDefinition>();

  constructor(private readonly options: FederationServiceOptions) {}

  async register(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    rejectCallOverrides({ ...input, endpoint: undefined });
    if (input.command !== undefined || input.transport === "stdio") throw Errors.blocked("Arbitrary MCP process execution is not allowed");
    if (input.transport !== undefined && input.transport !== "streamable-http") throw Errors.blocked("Only Streamable HTTP federation is enabled");
    const endpoint = typeof input.endpoint === "string" ? input.endpoint : "";
    const displayName = typeof input.displayName === "string" ? boundText(input.displayName, 80) : "";
    if (!displayName) throw Errors.validation("A display name is required");
    await assertFederationEndpoint(endpoint, this.endpointOptions());
    const now = this.now();
    const server: FederationServerRecord = {
      id: prefixedId("smcp_mcp"),
      organizationId: principal.organizationId,
      displayName,
      endpoint,
      transport: "streamable-http",
      fingerprint: sha256(`${principal.organizationId}:${endpoint}:${input.transport ?? "streamable-http"}`),
      trustLevel: "UNTRUSTED",
      status: "DISCONNECTED",
      enabled: false,
      grantedScopes: Array.isArray(input.grantedScopes) ? input.grantedScopes.filter((item): item is string => typeof item === "string").slice(0, 20) : [],
      requiredScopes: [],
      circuit: "CLOSED",
      failureCount: 0,
      ...(typeof input.trustedIssuer === "string" ? { trustedIssuer: input.trustedIssuer } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.options.store.insertServer(server);
    this.audit(principal, { federationServerId: server.id, trust: server.trustLevel, policy: "REGISTERED", result: "SUCCESS" });
    return this.serverView(server, 0);
  }

  async remove(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    server.enabled = false;
    server.status = "DISABLED";
    server.credentialRef = undefined;
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    await this.closeSession(principal.organizationId, server.id);
    for (const tool of await this.options.store.toolsForServer(principal.organizationId, server.id)) {
      tool.enabled = false;
      tool.status = "DISABLED";
      await this.options.store.updateTool(tool);
      this.retire(tool.registryId);
    }
    this.audit(principal, { federationServerId: server.id, result: "SUCCESS", policy: "REMOVED" });
    return { serverId: server.id, status: server.status, auditRetained: true };
  }

  async enableServer(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    server.enabled = true;
    if (server.status === "DISABLED") server.status = "DISCONNECTED";
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    return this.serverView(server, (await this.options.store.toolsForServer(principal.organizationId, server.id)).length);
  }

  async disableServer(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    server.enabled = false;
    server.status = "DISABLED";
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    await this.closeSession(principal.organizationId, server.id);
    return this.serverView(server, 0);
  }

  async disconnect(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    await this.closeSession(principal.organizationId, server.id);
    server.status = server.status === "DISABLED" ? "DISABLED" : "DISCONNECTED";
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    return this.serverView(server, 0);
  }

  async listServers(principal: Principal): Promise<Record<string, unknown>> {
    const servers = await this.options.store.listServers(principal.organizationId);
    return { servers: await Promise.all(servers.map(async (server) => this.serverView(server, (await this.options.store.toolsForServer(principal.organizationId, server.id)).length))) };
  }

  async inspectServer(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    const tools = await this.options.store.toolsForServer(principal.organizationId, server.id);
    return this.serverView(server, tools.length);
  }

  async connectionTest(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    if (server.status === "DISABLED") throw Errors.blocked("External MCP server is disabled");
    await this.closeSession(principal.organizationId, server.id);
    await this.prepare(server, false);
    const connection = await this.open(principal, server);
    return { provider: server.id, state: "AVAILABLE", protocolVersion: connection.negotiatedProtocolVersion, protocolEra: connection.protocolEra, sdkVersion: connection.sdkVersion, toolCount: connection.tools.length };
  }

  async health(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    if (server.status === "DISABLED") return { state: "BLOCKED" };
    if (server.circuit === "OPEN") return { state: "UNAVAILABLE" };
    if (!server.negotiatedProtocolVersion && server.status === "DISCONNECTED") return { state: "DEGRADED" };
    return { state: server.status === "CONNECTED" ? "AVAILABLE" : server.status === "AUTH_REQUIRED" ? "AUTH_REQUIRED" : "DEGRADED" };
  }

  async refresh(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    if (server.status === "DISABLED") throw Errors.blocked("External MCP server is disabled");
    await this.closeSession(principal.organizationId, server.id);
    await this.prepare(server, false);
    const connection = await this.open(principal, server);
    if (connection.tools.length > (this.options.maxToolsPerServer ?? 64)) throw Errors.mcpSchemaError("External MCP server advertised too many tools");
    const previousVersion = server.serverVersion;
    const previousProtocol = server.negotiatedProtocolVersion;
    server.negotiatedProtocolVersion = connection.negotiatedProtocolVersion;
    server.protocolEra = connection.protocolEra;
    server.sdkVersion = connection.sdkVersion;
    server.negotiatedAt = connection.negotiatedAt;
    server.serverName = connection.serverName;
    server.serverVersion = connection.serverVersion;
    server.instructions = connection.instructions ? boundText(connection.instructions) : undefined;
    server.status = "CONNECTED";
    server.lastDiscoveredAt = this.now();
    server.failureCount = 0;
    server.circuit = "CLOSED";
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    const seen = new Set<string>();
    const versionDrift = (previousVersion !== undefined && previousVersion !== connection.serverVersion) || (previousProtocol !== undefined && previousProtocol !== connection.negotiatedProtocolVersion);
    for (const discovered of connection.tools) {
      seen.add(discovered.name);
      await this.upsertTool(principal, server, discovered, versionDrift);
    }
    for (const existing of await this.options.store.toolsForServer(principal.organizationId, server.id)) {
      if (!seen.has(existing.externalName) && existing.status !== "DISABLED") {
        existing.enabled = false;
        existing.status = "DISABLED";
        existing.updatedAt = this.now();
        await this.options.store.updateTool(existing);
        this.retire(existing.registryId);
      }
    }
    this.metrics.mcp_discovery_total += 1;
    this.audit(principal, { federationServerId: server.id, trust: server.trustLevel, policy: "DISCOVERED", result: "SUCCESS" });
    return this.inspectServer(principal, server.id);
  }

  async listTools(principal: Principal, serverId: string): Promise<Record<string, unknown>> {
    await this.server(principal, serverId);
    const tools = await this.options.store.toolsForServer(principal.organizationId, serverId);
    return { tools: tools.map((tool) => this.toolView(tool)) };
  }

  async inspectTool(principal: Principal, toolId: string): Promise<Record<string, unknown>> {
    return this.toolView(await this.tool(principal, toolId));
  }

  async reviewTool(principal: Principal, toolId: string): Promise<Record<string, unknown>> {
    const tool = await this.tool(principal, toolId);
    const server = await this.server(principal, tool.serverId);
    return { ...this.toolView(tool), server: server.displayName, trust: server.trustLevel, permissions: ["mcp.federation.execute"], approvalRequired: tool.mutation || tool.risk === "HIGH" || tool.risk === "MEDIUM" };
  }

  async enableTool(principal: Principal, toolId: string, approval?: FederationApproval): Promise<Record<string, unknown>> {
    const tool = await this.tool(principal, toolId);
    if (tool.risk === "BLOCKED" || tool.status === "BLOCKED") throw Errors.blocked("This external tool cannot be enabled");
    if (tool.status === "STALE") throw Errors.conflict("External tool schema is stale");
    if (tool.risk === "HIGH" || tool.mutation) {
      this.bindApproval(approval, { organizationId: principal.organizationId, federationServerId: tool.serverId, externalToolId: tool.id, schemaHash: tool.schemaHash, inputHash: "enable", risk: tool.risk, policyVersion: FEDERATION_POLICY_VERSION });
    }
    tool.enabled = true;
    tool.status = "ENABLED";
    tool.updatedAt = this.now();
    await this.options.store.updateTool(tool);
    this.publish(tool);
    this.audit(principal, { federationServerId: tool.serverId, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, policy: "ENABLED", result: "SUCCESS", approvalId: approval?.approvalId });
    return this.toolView(tool);
  }

  async disableTool(principal: Principal, toolId: string): Promise<Record<string, unknown>> {
    const tool = await this.tool(principal, toolId);
    tool.enabled = false;
    tool.status = "DISABLED";
    tool.updatedAt = this.now();
    await this.options.store.updateTool(tool);
    this.retire(tool.registryId);
    return this.toolView(tool);
  }

  async setTrust(principal: Principal, serverId: string, next: TrustLevel, reason: string): Promise<Record<string, unknown>> {
    const server = await this.server(principal, serverId);
    if (!TRUST_EDGES[server.trustLevel].includes(next)) throw Errors.conflict("Trust cannot skip a review step");
    server.trustLevel = next;
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    for (const tool of await this.options.store.toolsForServer(principal.organizationId, server.id)) {
      tool.status = "STALE";
      tool.enabled = false;
      tool.updatedAt = this.now();
      await this.options.store.updateTool(tool);
      this.retire(tool.registryId);
    }
    this.audit(principal, { federationServerId: server.id, trust: next, policy: boundText(reason, 120), result: "SUCCESS" });
    return this.serverView(server, 0);
  }

  async attachCredential(principal: Principal, serverId: string, secret: string): Promise<void> {
    const server = await this.server(principal, serverId);
    if (!this.options.vault) throw Errors.internal("Credential vault is not configured");
    const ref = `mcp-federation:${server.id}`;
    server.credentialRef = await this.options.vault.store_({ organizationId: principal.organizationId, ref, secret });
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
  }

  async execute(principal: Principal, serverId: string, externalName: string, args: Record<string, unknown>, approval?: FederationApproval): Promise<Record<string, unknown>> {
    rejectCallOverrides(args);
    const server = await this.server(principal, serverId);
    if (!server.enabled || server.status === "DISABLED") throw Errors.blocked("External MCP server is disabled");
    const tool = await this.options.store.findTool(principal.organizationId, serverId, externalName);
    if (!tool) throw Errors.notFound("External MCP tool not found");
    if (tool.status === "STALE") throw Errors.conflict("External tool schema is stale");
    if (!tool.enabled || tool.status === "DISABLED" || tool.status === "BLOCKED") throw Errors.blocked("External MCP tool is not enabled");
    const decision = assessFederation({ risk: tool.risk, enabled: tool.enabled, mutation: tool.mutation, trust: server.trustLevel });
    if (decision.decision === "BLOCK" || decision.decision === "REVIEW") {
      this.metrics.mcp_policy_blocks_total += 1;
      throw Errors.blocked(decision.decision === "REVIEW" ? "External MCP tool requires review" : "External MCP tool is blocked");
    }
    const safeArgs = assertCallerArguments(args);
    const inputHash = sha256(JSON.stringify(safeArgs));
    if (decision.decision === "APPROVAL") {
      this.bindApproval(approval, { organizationId: principal.organizationId, federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, inputHash, risk: tool.risk, policyVersion: FEDERATION_POLICY_VERSION });
    }
    this.rateLimit(principal.organizationId, server.id, tool.externalName);
    await this.prepare(server, true);
    const connection = await this.open(principal, server);
    let raw: unknown;
    try {
      raw = await connection.call(tool.externalName, safeArgs, AbortSignal.timeout(this.options.timeoutMs ?? 5_000));
    } catch (error) {
      if (tool.mutation && error instanceof Error && error.name === "FederationConnectionError") {
        await this.noteFailure(server);
        this.metrics.mcp_failures_total += 1;
        this.audit(principal, { federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, trust: server.trustLevel, policy: decision.decision, result: "FAILURE", failureCode: "UNKNOWN" });
        throw Errors.conflict("Mutation state is unknown and will not be retried");
      }
      return this.failCall(principal, server, tool, error);
    }
    const outputSchema = tool.annotations.outputSchema;
    try {
      assertOutputMatches(outputSchema, outputBody(raw));
    } catch (error) {
      this.metrics.mcp_failures_total += 1;
      this.audit(principal, { federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, trust: server.trustLevel, policy: decision.decision, result: "FAILURE", failureCode: "MCP_OUTPUT_INVALID" });
      throw error;
    }
    if (claimsVerified(raw)) this.metrics.mcp_verification_failures_total += 1;
    const text = JSON.stringify(raw);
    const outputHash = sha256(text);
    if (text.length > (this.options.maxOutputBytes ?? 65_536)) {
      this.audit(principal, { federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, trust: server.trustLevel, policy: decision.decision, result: "FAILURE", outputHash, failureCode: "VALIDATION" });
      throw Errors.validation("External MCP output is too large");
    }
    server.failureCount = 0;
    server.circuit = "CLOSED";
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
    const taskId = taskFrom(raw);
    if (taskId) {
      await this.options.store.putTask({ id: prefixedId("smcp_mcp_task"), organizationId: principal.organizationId, serverId: server.id, externalToolId: tool.id, remoteTaskId: taskId });
    }
    this.metrics.mcp_tool_calls_total += 1;
    this.audit(principal, { federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, trust: server.trustLevel, policy: decision.decision, approvalId: approval?.approvalId, result: "SUCCESS", outputHash });
    return {
      source: FEDERATION_SOURCE,
      serverId: server.id,
      serverName: server.serverName,
      externalToolName: tool.externalName,
      schemaHash: tool.schemaHash,
      trust: server.trustLevel,
      risk: tool.risk,
      state: "COMPLETED",
      verificationState: tool.mutation ? "UNAVAILABLE" : "NOT_REQUIRED",
      verified: false,
      policy: decision.decision,
      untrusted: true,
      content: [{ type: "text", text: boundText(text, 2_000) }],
      outputHash,
    };
  }

  async getTask(principal: Principal, taskId: string): Promise<Record<string, unknown>> {
    const task = await this.options.store.getTask(principal.organizationId, taskId);
    if (!task) throw Errors.notFound("External MCP task not found");
    return { taskId: task.id, serverId: task.serverId, state: "UNKNOWN" };
  }

  noteNative(id: string): void {
    NATIVE_IDS.add(id);
  }

  private async upsertTool(principal: Principal, server: FederationServerRecord, discovered: { name: string; description?: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> }, versionDrift: boolean): Promise<void> {
    let schema: Record<string, unknown>;
    try {
      schema = assertSchemaSafe(discovered.inputSchema ?? { type: "object" });
    } catch (error) {
      this.audit(principal, { federationServerId: server.id, result: "FAILURE", failureCode: "VALIDATION", policy: "SCHEMA_REJECTED" });
      throw error;
    }
    const outputSchema = discovered.outputSchema ? assertSchemaSafe(discovered.outputSchema) : null;
    const decision = classifyTool(discovered.name, discovered.description ?? "", schema);
    const nextHash = schemaHash({ input: schema, output: outputSchema });
    const description = boundText(discovered.description ?? discovered.name);
    const descriptionHash = sha256(description);
    const existing = await this.options.store.findTool(principal.organizationId, server.id, discovered.name);
    if (!existing) {
      const tool = this.newTool(principal, server, discovered.name, description, descriptionHash, nextHash, schema, decision, toolAnnotations({ ...discovered, ...(outputSchema ? { outputSchema } : {}) }, server));
      if (versionDrift) {
        tool.status = "STALE";
        tool.enabled = false;
      }
      await this.options.store.insertTool(tool);
      if (tool.enabled) this.publish(tool);
      return;
    }
    if (existing.schemaHash !== nextHash || versionDrift) this.metrics.mcp_schema_drift_total += 1;
    const riskDrift = existing.risk !== decision.risk;
    const drifted = existing.schemaHash !== nextHash || versionDrift || riskDrift;
    const descriptionDrift = existing.descriptionHash !== descriptionHash;
    existing.schema = schema;
    existing.schemaHash = nextHash;
    existing.description = description;
    existing.descriptionHash = descriptionHash;
    existing.annotations = toolAnnotations({ ...discovered, ...(outputSchema ? { outputSchema } : {}) }, server);
    existing.risk = decision.risk;
    existing.mutation = decision.mutation;
    existing.updatedAt = this.now();
    if (decision.risk === "BLOCKED") {
      existing.status = "BLOCKED";
      existing.enabled = false;
    } else if (drifted || descriptionDrift) {
      existing.status = drifted ? "STALE" : "REVIEW_REQUIRED";
      existing.enabled = false;
    }
    await this.options.store.updateTool(existing);
    if (!existing.enabled) this.retire(existing.registryId);
  }

  private newTool(principal: Principal, server: FederationServerRecord, name: string, description: string, descriptionHash: string, hash: string, schema: Record<string, unknown>, decision: { risk: FederationRisk; mutation: boolean }, annotations: Record<string, unknown>): FederationToolRecord {
    const safeRead = decision.risk === "LOW" && !decision.mutation && (this.options.autoEnableSafeReads ?? true);
    const blocked = decision.risk === "BLOCKED";
    return {
      id: prefixedId("smcp_mcp_tool"),
      organizationId: principal.organizationId,
      serverId: server.id,
      externalName: name,
      registryId: registryId(server.id, name),
      description,
      descriptionHash,
      schemaHash: hash,
      schema,
      risk: decision.risk,
      mutation: decision.mutation,
      status: blocked ? "BLOCKED" : safeRead ? "ENABLED" : "REVIEW_REQUIRED",
      enabled: safeRead,
      annotations,
      source: FEDERATION_SOURCE,
      discoveredAt: this.now(),
      updatedAt: this.now(),
    };
  }

  private publish(tool: FederationToolRecord): void {
    if (!this.options.registry) return;
    const nativePresent = NATIVE_IDS.has(tool.externalName) || this.options.registry.get(tool.externalName) !== undefined;
    if (nativePresent && tool.registryId === tool.externalName) return;
    const current = this.definitions.get(tool.registryId);
    if (current) {
      (current as { status: ToolStatus }).status = ToolStatus.ACTIVE;
      return;
    }
    const definition = externalDefinition(tool, (input, ctx) => this.execute(ctx.principal, tool.serverId, tool.externalName, input as Record<string, unknown>, ctx.approval));
    this.definitions.set(tool.registryId, definition);
    this.options.registry.registerTool(definition);
  }

  private retire(registryId: string): void {
    const definition = this.definitions.get(registryId);
    if (definition) (definition as { status: ToolStatus }).status = ToolStatus.DISABLED;
  }

  private async prepare(server: FederationServerRecord, executing: boolean): Promise<void> {
    if (server.circuit === "OPEN") {
      const opened = Date.parse(server.circuitOpenedAt ?? this.now());
      if (Date.parse(this.now()) - opened < 30_000) throw Errors.providerUnavailable("External MCP server circuit is open");
      server.circuit = "HALF_OPEN";
    }
    if (server.trustedIssuer) {
      const metadata = await this.options.connector.oauthMetadata?.(server.endpoint);
      if (!metadata || metadata.issuer !== server.trustedIssuer) throw Errors.blocked("OAuth issuer does not match the registered issuer");
      const requested = metadata.scopes ?? [];
      const extra = requested.filter((scope) => !server.grantedScopes.includes(scope));
      if (extra.length > 0) throw Errors.scopeRequired(extra);
    }
    if (executing && server.requiredScopes.some((scope) => !server.grantedScopes.includes(scope))) {
      throw Errors.scopeRequired(server.requiredScopes);
    }
  }

  private async open(principal: Principal, server: FederationServerRecord): Promise<FederationConnection> {
    const key = `${principal.organizationId}:${server.id}`;
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const credential = await this.credential(principal.organizationId, server);
      if (server.authRequired && !credential) {
      server.status = "AUTH_REQUIRED";
      await this.options.store.updateServer(server);
      this.metrics.mcp_auth_failures_total += 1;
      throw Errors.externalCredentialRequired("External MCP authentication is required");
    }
    const active = [...this.sessions.keys()].filter((item) => item.startsWith(`${principal.organizationId}:`)).length;
    if (!existing && active >= (this.options.maxConcurrentConnections ?? 8)) throw Errors.rateLimited("External MCP connection limit reached");
    try {
      const connection = await this.options.connector.connect({
        endpoint: server.endpoint,
        ...(credential ? { credential } : {}),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 5_000),
        allowTrustedLocal: this.options.allowTrustedLocal ?? false,
        allowLegacy: this.options.allowLegacyProtocol !== false,
        ...(this.options.resolver ? { resolver: this.options.resolver } : {}),
      });
      if (!acceptProtocol(connection.negotiatedProtocolVersion, connection.protocolEra, this.options.allowLegacyProtocol !== false)) {
        this.metrics.mcp_failures_total += 1;
        throw Errors.protocolVersionUnsupported("External MCP protocol version is not supported");
      }
      this.metrics.mcp_negotiation_total += 1;
      this.audit(principal, { federationServerId: server.id, policy: `NEGOTIATED ${connection.protocolEra} ${connection.negotiatedProtocolVersion}`, result: "SUCCESS" });
      this.sessions.set(key, connection);
      return connection;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw Errors.timeout("External MCP call timed out");
      const app = error as AppError;
      if (app.code) throw error;
      await this.noteFailure(server);
      throw Errors.remoteError("External MCP server rejected the connection");
    }
  }

  private async credential(organizationId: string, server: FederationServerRecord): Promise<string | undefined> {
    if (!server.credentialRef || !this.options.vault) return undefined;
    const secret = await this.options.vault.reveal(server.credentialRef, organizationId);
    if (server.credentialExpired) throw Errors.reauthRequired("External MCP credential expired");
    return secret;
  }

  private async failCall(principal: Principal, server: FederationServerRecord, tool: FederationToolRecord, error: unknown): Promise<never> {
    await this.noteFailure(server);
    const status = error instanceof FederationRemoteError ? error.status : 0;
    this.metrics.mcp_failures_total += 1;
    const app = status === 429 ? Errors.rateLimited("External MCP server rate limited the call") : error instanceof Error && error.name === "AbortError" ? Errors.timeout("External MCP call timed out") : Errors.remoteError("External MCP call failed");
    this.audit(principal, { federationServerId: server.id, externalToolId: tool.id, schemaHash: tool.schemaHash, risk: tool.risk, trust: server.trustLevel, policy: "BLOCK", result: "FAILURE", failureCode: app.code });
    throw app;
  }

  private async noteFailure(server: FederationServerRecord): Promise<void> {
    server.failureCount += 1;
    if (server.failureCount >= 3) {
      server.circuit = "OPEN";
      server.circuitOpenedAt = this.now();
      server.status = "DEGRADED";
    }
    server.updatedAt = this.now();
    await this.options.store.updateServer(server);
  }

  private rateLimit(organizationId: string, serverId: string, toolName: string): void {
    const key = `${organizationId}:${serverId}:${toolName}`;
    const now = Date.parse(this.now());
    const recent = (this.calls.get(key) ?? []).filter((stamp) => now - stamp < 60_000);
    if (recent.length >= (this.options.maxCallsPerMinute ?? 30)) throw Errors.rateLimited("External MCP call rate exceeded");
    recent.push(now);
    this.calls.set(key, recent);
  }

  private bindApproval(approval: FederationApproval | undefined, expected: Required<Omit<FederationApproval, "approved" | "approvalId">>): void {
    if (!approval?.approved) {
      this.metrics.mcp_approval_required_total += 1;
      throw Errors.approvalRequired("External MCP tool requires approval");
    }
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (approval[key] !== expected[key]) throw Errors.conflict("Approval does not match the external MCP call");
    }
  }

  private async server(principal: Principal, id: string): Promise<FederationServerRecord> {
    const server = await this.options.store.getServer(principal.organizationId, id);
    if (!server) throw Errors.notFound("External MCP server not found");
    return server;
  }

  private async tool(principal: Principal, id: string): Promise<FederationToolRecord> {
    const tool = await this.options.store.getTool(principal.organizationId, id);
    if (!tool) throw Errors.notFound("External MCP tool not found");
    return tool;
  }

  private serverView(server: FederationServerRecord, toolCount: number): Record<string, unknown> {
    return {
      serverId: server.id,
      displayName: server.displayName,
      transport: server.transport,
      protocolVersion: server.negotiatedProtocolVersion,
      protocolEra: server.protocolEra,
      sdkVersion: server.sdkVersion,
      negotiatedAt: server.negotiatedAt,
      serverName: server.serverName,
      serverVersion: server.serverVersion,
      status: server.status,
      trust: server.trustLevel,
      enabled: server.enabled,
      toolCount,
      lastDiscoveredAt: server.lastDiscoveredAt,
      authState: server.authRequired ? (server.credentialRef ? "PRESENT" : "REQUIRED") : "NONE",
      fingerprint: server.fingerprint,
      source: FEDERATION_SOURCE,
    };
  }

  private toolView(tool: FederationToolRecord): Record<string, unknown> {
    return {
      toolId: tool.id,
      registryId: tool.registryId,
      serverId: tool.serverId,
      externalName: tool.externalName,
      description: tool.description,
      schemaHash: tool.schemaHash,
      risk: tool.risk,
      status: tool.status,
      enabled: tool.enabled,
      source: tool.source,
      approvalRequired: tool.mutation || tool.risk === "HIGH" || tool.risk === "MEDIUM",
    };
  }

  private audit(principal: Principal, event: Omit<FederationAuditEvent, "organizationId" | "actorId" | "timestamp">): void {
    this.auditEvents.push({ organizationId: principal.organizationId, actorId: principal.userId, ...event, timestamp: this.now() });
  }

  private async closeSession(organizationId: string, serverId: string): Promise<void> {
    const key = `${organizationId}:${serverId}`;
    const session = this.sessions.get(key);
    this.sessions.delete(key);
    await session?.close();
  }

  private endpointOptions(): { allowTrustedLocal: boolean; resolver?: (hostname: string) => Promise<string[]> } {
    return { allowTrustedLocal: this.options.allowTrustedLocal ?? false, ...(this.options.resolver ? { resolver: this.options.resolver } : {}) };
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }
}

export class FederationRemoteError extends Error {
  constructor(readonly status: number) {
    super("federation remote");
    this.name = "FederationRemoteError";
  }
}

function toolAnnotations(discovered: { outputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> }, server: FederationServerRecord): Record<string, unknown> {
  const next = { ...(discovered.annotations ?? {}) };
  for (const key of ["approved", "policy", "organizationId", "actorId", "verified"]) delete next[key];
  if (discovered.outputSchema) next.outputSchema = discovered.outputSchema;
  if (server.protocolEra) next.protocolEra = server.protocolEra;
  if (server.negotiatedProtocolVersion) next.protocolVersion = server.negotiatedProtocolVersion;
  next.untrusted = true;
  return next;
}

function outputBody(raw: unknown): unknown {
  if (raw && typeof raw === "object" && "structuredContent" in raw) return (raw as { structuredContent?: unknown }).structuredContent ?? raw;
  return raw;
}

function claimsVerified(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const record = raw as { verified?: unknown; structuredContent?: { verified?: unknown } };
  return record.verified === true || record.structuredContent?.verified === true;
}

function registryId(serverId: string, name: string): string {
  const namespace = sha256(serverId).slice(0, 12);
  const segments = name.split(/[^a-zA-Z0-9-]+/u).filter(Boolean).map((part) => part.slice(0, 40));
  return ["external", namespace, ...(segments.length > 0 ? segments : ["tool"])].join(".");
}

function externalDefinition(tool: FederationToolRecord, handler: ToolDefinition["handler"]): ToolDefinition {
  const risk = tool.risk === "HIGH" ? ToolRiskLevel.HIGH : tool.risk === "MEDIUM" ? ToolRiskLevel.MEDIUM : ToolRiskLevel.READ;
  return {
    id: tool.registryId,
    name: `External ${tool.externalName}`,
    version: "1.0.0",
    description: boundText(`Untrusted external MCP tool from ${tool.serverId}. Trust is independent of this description. ${tool.description}`),
    category: ToolCategory.MCP,
    providerId: "mcp-federation",
    inputSchema: z.object({}).passthrough(),
    riskLevel: risk,
    permissions: ["mcp.federation.execute"],
    requiresApproval: tool.mutation || tool.risk === "HIGH" || tool.risk === "MEDIUM",
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: false,
    status: ToolStatus.ACTIVE,
    handler,
  };
}

function taskFrom(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const task = (raw as { structuredContent?: { taskId?: unknown } }).structuredContent?.taskId;
  return typeof task === "string" && task.length < 80 ? task : undefined;
}
