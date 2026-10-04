import type { Database, Querier } from "@super-mcp/database";
import { Errors } from "@super-mcp/core";
import type { FederationStore } from "./store.js";
import type { FederationServerRecord, FederationTask, FederationToolRecord, ServerState, TrustLevel } from "./types.js";
import { FEDERATION_SOURCE } from "./types.js";

export class PgFederationStore implements FederationStore {
  constructor(private readonly db: Database) {}

  async insertServer(server: FederationServerRecord): Promise<void> {
    await this.tx(server.organizationId, (q) => q.query(
      `INSERT INTO mcp_federation_servers (
        id, organization_id, display_name, endpoint, transport, negotiated_protocol_version, server_name,
        server_version, instructions, fingerprint, trust_level, status, enabled, trusted_issuer,
        granted_scopes, required_scopes, credential_ref, auth_required, credential_expired, circuit,
        failure_count, circuit_opened_at, created_at, updated_at, last_discovered_at, protocol_era, sdk_version, negotiated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
      serverParams(server),
    ));
  }

  async updateServer(server: FederationServerRecord): Promise<void> {
    const rows = await this.tx(server.organizationId, (q) => q.query<{ id: string }>(
      `UPDATE mcp_federation_servers SET
        negotiated_protocol_version=$3, server_name=$4, server_version=$5, instructions=$6, trust_level=$7,
        status=$8, enabled=$9, granted_scopes=$10, required_scopes=$11, credential_ref=$12, auth_required=$13,
        credential_expired=$14, circuit=$15, failure_count=$16, circuit_opened_at=$17, updated_at=$18, last_discovered_at=$19,
        protocol_era=$20, sdk_version=$21, negotiated_at=$22
       WHERE id=$1 AND organization_id=$2 RETURNING id`,
      [
        server.id, server.organizationId, server.negotiatedProtocolVersion ?? null, server.serverName ?? null,
        server.serverVersion ?? null, server.instructions ?? null, server.trustLevel, server.status, server.enabled,
        [...server.grantedScopes], [...server.requiredScopes], server.credentialRef ?? null, Boolean(server.authRequired),
        Boolean(server.credentialExpired), server.circuit, server.failureCount, server.circuitOpenedAt ?? null,
        server.updatedAt, server.lastDiscoveredAt ?? null, server.protocolEra ?? null, server.sdkVersion ?? null, server.negotiatedAt ?? null,
      ],
    ));
    if (rows.length === 0) throw Errors.notFound("External MCP server not found");
  }

  async getServer(organizationId: string, id: string): Promise<FederationServerRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<ServerRow>("SELECT * FROM mcp_federation_servers WHERE id=$1 AND organization_id=$2", [id, organizationId]));
    return rows[0] ? toServer(rows[0]) : undefined;
  }

  async listServers(organizationId: string): Promise<FederationServerRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<ServerRow>("SELECT * FROM mcp_federation_servers WHERE organization_id=$1 ORDER BY created_at", [organizationId]));
    return rows.map(toServer);
  }

  async insertTool(tool: FederationToolRecord): Promise<void> {
    await this.tx(tool.organizationId, (q) => q.query(
      `INSERT INTO mcp_federation_tools (
        id, organization_id, server_id, external_name, registry_id, description, description_hash, schema_hash,
        schema, risk, mutation, status, enabled, annotations, source, discovered_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14::jsonb,$15,$16,$17)`,
      toolParams(tool),
    ));
  }

  async updateTool(tool: FederationToolRecord): Promise<void> {
    const rows = await this.tx(tool.organizationId, (q) => q.query<{ id: string }>(
      `UPDATE mcp_federation_tools SET description=$3, description_hash=$4, schema_hash=$5, schema=$6::jsonb,
        risk=$7, mutation=$8, status=$9, enabled=$10, annotations=$11::jsonb, updated_at=$12
       WHERE id=$1 AND organization_id=$2 RETURNING id`,
      [tool.id, tool.organizationId, tool.description, tool.descriptionHash, tool.schemaHash, JSON.stringify(tool.schema), tool.risk, tool.mutation, tool.status, tool.enabled, JSON.stringify(tool.annotations), tool.updatedAt],
    ));
    if (rows.length === 0) throw Errors.notFound("External MCP tool not found");
  }

  async getTool(organizationId: string, id: string): Promise<FederationToolRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<ToolRow>("SELECT * FROM mcp_federation_tools WHERE id=$1 AND organization_id=$2", [id, organizationId]));
    return rows[0] ? toTool(rows[0]) : undefined;
  }

  async toolsForServer(organizationId: string, serverId: string): Promise<FederationToolRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<ToolRow>("SELECT * FROM mcp_federation_tools WHERE organization_id=$1 AND server_id=$2", [organizationId, serverId]));
    return rows.map(toTool);
  }

  async findTool(organizationId: string, serverId: string, externalName: string): Promise<FederationToolRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<ToolRow>("SELECT * FROM mcp_federation_tools WHERE organization_id=$1 AND server_id=$2 AND external_name=$3", [organizationId, serverId, externalName]));
    return rows[0] ? toTool(rows[0]) : undefined;
  }

  async putTask(task: FederationTask): Promise<void> {
    await this.tx(task.organizationId, (q) => q.query(
      "INSERT INTO mcp_federation_tasks (id, organization_id, server_id, external_tool_id, remote_task_id) VALUES ($1,$2,$3,$4,$5)",
      [task.id, task.organizationId, task.serverId, task.externalToolId, task.remoteTaskId],
    ));
  }

  async getTask(organizationId: string, id: string): Promise<FederationTask | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<FederationTask & { organization_id: string; server_id: string; external_tool_id: string; remote_task_id: string }>(
      "SELECT id, organization_id, server_id, external_tool_id, remote_task_id FROM mcp_federation_tasks WHERE id=$1 AND organization_id=$2",
      [id, organizationId],
    ));
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, organizationId: row.organization_id, serverId: row.server_id, externalToolId: row.external_tool_id, remoteTaskId: row.remote_task_id };
  }

  private tx<T>(organizationId: string, fn: (db: Querier) => Promise<T>): Promise<T> {
    return this.db.withTenant({ organizationId, userId: organizationId }, fn);
  }
}

interface ServerRow {
  id: string;
  organization_id: string;
  display_name: string;
  endpoint: string;
  transport: "streamable-http";
  negotiated_protocol_version: string | null;
  server_name: string | null;
  server_version: string | null;
  instructions: string | null;
  fingerprint: string;
  trust_level: TrustLevel;
  status: ServerState;
  enabled: boolean;
  trusted_issuer: string | null;
  granted_scopes: string[] | null;
  required_scopes: string[] | null;
  credential_ref: string | null;
  auth_required: boolean;
  credential_expired: boolean;
  circuit: "CLOSED" | "OPEN" | "HALF_OPEN";
  failure_count: number;
  circuit_opened_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  last_discovered_at: Date | string | null;
  protocol_era: "MODERN" | "LEGACY" | null;
  sdk_version: string | null;
  negotiated_at: Date | string | null;
}

interface ToolRow {
  id: string;
  organization_id: string;
  server_id: string;
  external_name: string;
  registry_id: string;
  description: string;
  description_hash: string;
  schema_hash: string;
  schema: Record<string, unknown>;
  risk: FederationToolRecord["risk"];
  mutation: boolean;
  status: FederationToolRecord["status"];
  enabled: boolean;
  annotations: Record<string, unknown>;
  source: typeof FEDERATION_SOURCE;
  discovered_at: Date | string;
  updated_at: Date | string;
}

function serverParams(server: FederationServerRecord): unknown[] {
  return [
    server.id, server.organizationId, server.displayName, server.endpoint, server.transport,
    server.negotiatedProtocolVersion ?? null, server.serverName ?? null, server.serverVersion ?? null,
    server.instructions ?? null, server.fingerprint, server.trustLevel, server.status, server.enabled,
    server.trustedIssuer ?? null, [...server.grantedScopes], [...server.requiredScopes], server.credentialRef ?? null,
    Boolean(server.authRequired), Boolean(server.credentialExpired), server.circuit, server.failureCount,
    server.circuitOpenedAt ?? null, server.createdAt, server.updatedAt, server.lastDiscoveredAt ?? null,
    server.protocolEra ?? null, server.sdkVersion ?? null, server.negotiatedAt ?? null,
  ];
}

function toolParams(tool: FederationToolRecord): unknown[] {
  return [
    tool.id, tool.organizationId, tool.serverId, tool.externalName, tool.registryId, tool.description,
    tool.descriptionHash, tool.schemaHash, JSON.stringify(tool.schema), tool.risk, tool.mutation, tool.status,
    tool.enabled, JSON.stringify(tool.annotations), tool.source, tool.discoveredAt, tool.updatedAt,
  ];
}

function toServer(row: ServerRow): FederationServerRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    displayName: row.display_name,
    endpoint: row.endpoint,
    transport: "streamable-http",
    ...(row.negotiated_protocol_version ? { negotiatedProtocolVersion: row.negotiated_protocol_version } : {}),
    ...(row.server_name ? { serverName: row.server_name } : {}),
    ...(row.server_version ? { serverVersion: row.server_version } : {}),
    ...(row.instructions ? { instructions: row.instructions } : {}),
    fingerprint: row.fingerprint,
    trustLevel: row.trust_level,
    status: row.status,
    enabled: row.enabled,
    ...(row.trusted_issuer ? { trustedIssuer: row.trusted_issuer } : {}),
    grantedScopes: row.granted_scopes ?? [],
    requiredScopes: row.required_scopes ?? [],
    ...(row.credential_ref ? { credentialRef: row.credential_ref } : {}),
    authRequired: row.auth_required,
    credentialExpired: row.credential_expired,
    circuit: row.circuit,
    failureCount: row.failure_count,
    ...(row.circuit_opened_at ? { circuitOpenedAt: stamp(row.circuit_opened_at) } : {}),
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    ...(row.last_discovered_at ? { lastDiscoveredAt: stamp(row.last_discovered_at) } : {}),
    ...(row.protocol_era ? { protocolEra: row.protocol_era } : {}),
    ...(row.sdk_version ? { sdkVersion: row.sdk_version } : {}),
    ...(row.negotiated_at ? { negotiatedAt: stamp(row.negotiated_at) } : {}),
  };
}

function toTool(row: ToolRow): FederationToolRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    serverId: row.server_id,
    externalName: row.external_name,
    registryId: row.registry_id,
    description: row.description,
    descriptionHash: row.description_hash,
    schemaHash: row.schema_hash,
    schema: row.schema,
    risk: row.risk,
    mutation: row.mutation,
    status: row.status,
    enabled: row.enabled,
    annotations: row.annotations ?? {},
    source: FEDERATION_SOURCE,
    discoveredAt: stamp(row.discovered_at),
    updatedAt: stamp(row.updated_at),
  };
}

function stamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
