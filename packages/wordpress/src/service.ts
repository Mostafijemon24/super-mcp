import { randomBytes } from "node:crypto";
import { Errors } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import {
  generatePairingToken,
  hashPairingToken,
  isWellFormedPairingToken,
  PAIRING_TOKEN_TTL_MS,
} from "@super-mcp/connections";
import type { NonceStore } from "@super-mcp/connector-protocol";
import { InMemoryNonceStore, verifyRequest } from "@super-mcp/connector-protocol";
import type {
  ConnectionFullRow,
  ConsumedPairing,
  ConnectorAuthRow,
  PairingSessionRow,
  WebsiteRow,
} from "@super-mcp/database";
import { CONNECTOR_CAPABILITIES, PROTOCOL_VERSION } from "@super-mcp/connector-protocol";
import { WordPressConnectorClient } from "./connector-client.js";
import {
  ConnectorHealthSchema,
  ConnectorRepairResultSchema,
  ConnectorSiteInfoSchema,
  isRepairAction,
  REPAIR_ACTION_PARAMS,
  type ConnectorHealth,
  type ConnectorRepairResult,
  type ConnectorSiteInfo,
} from "./operations.js";
import {
  buildRepairPlan,
  deriveFindings,
  isCheckResolved,
  summarizeHealth,
  type Finding,
  type RepairPlan,
} from "./diagnosis.js";
import { WP_FULL_SCOPES, type WpScope } from "./scopes.js";

/** Minimal tenant context (userId + organizationId) used by repository calls. */
export interface TenantCtxLike {
  readonly userId: string;
  readonly organizationId: string;
}

/** Subset of the vault surface the service needs (satisfied by CredentialVault). */
export interface VaultLike {
  store_(input: { organizationId: string; ref: string; secret: string }): Promise<string>;
  reveal(id: string, organizationId: string): Promise<string | undefined>;
}

export interface WebsiteReader {
  get(ctx: TenantCtxLike, id: string): Promise<WebsiteRow | undefined>;
}

export interface WpConnectionRepo {
  createPairing(ctx: TenantCtxLike, input: { websiteId: string; siteUrl: string }): Promise<ConnectionFullRow>;
  getFull(ctx: TenantCtxLike, id: string): Promise<ConnectionFullRow | undefined>;
  findByWebsite(ctx: TenantCtxLike, websiteId: string): Promise<ConnectionFullRow[]>;
  markVerified(ctx: TenantCtxLike, id: string, input: { ok: boolean; error?: string }): Promise<void>;
}

export interface PairingRepo {
  create(
    ctx: TenantCtxLike,
    input: { websiteId: string; connectionId: string; siteUrl: string; tokenHash: string; expiresAt: Date },
  ): Promise<PairingSessionRow>;
}

export interface ConnectorAdminRepo {
  consumePairing(tokenHash: string, now?: Date): Promise<ConsumedPairing>;
  activateConnection(input: {
    connectionId: string;
    organizationId: string;
    credentialId: string;
    scopes: readonly string[];
    account: Record<string, unknown>;
    connectorVersion: string;
  }): Promise<void>;
  getConnectorAuth(connectionId: string): Promise<ConnectorAuthRow | undefined>;
  recordHeartbeat(input: { connectionId: string; organizationId: string; connectorVersion?: string }): Promise<void>;
}

export interface WordPressServiceDeps {
  readonly websites: WebsiteReader;
  readonly wpConnections: WpConnectionRepo;
  readonly pairing: PairingRepo;
  readonly connectorAdmin: ConnectorAdminRepo;
  readonly vault: VaultLike;
  readonly client: WordPressConnectorClient;
  readonly authz?: AuthorizationService;
  readonly nonceStore?: NonceStore;
  readonly tokenTtlMs?: number;
  readonly defaultScopes?: readonly WpScope[];
  readonly maxSkewSeconds?: number;
}

/** A fully-resolved, ready-to-call connection (secret revealed in-memory only). */
export interface ResolvedConnection {
  readonly connection: ConnectionFullRow;
  readonly siteUrl: string;
  readonly secret: string;
  readonly scopes: readonly string[];
  /** Capabilities advertised by this connector at pairing (negotiated). */
  readonly capabilities: readonly string[];
}

export interface ConnectionSelector {
  readonly connectionId?: string;
  readonly websiteId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KNOWN_CAPABILITIES: readonly string[] = Object.values(CONNECTOR_CAPABILITIES);
const DEFAULT_CAPABILITIES: readonly string[] = KNOWN_CAPABILITIES;

function tenantCtx(principal: Principal): { userId: string; organizationId: string } {
  return { userId: principal.userId, organizationId: principal.organizationId };
}

function credentialRef(connectionId: string): string {
  return `wp-connector:${connectionId}`;
}

/**
 * WordPressService (§8) — the server-side brain of the WordPress vertical.
 *
 * The connector is a thin, dumb executor; ALL reasoning (diagnosis, planning,
 * verification) lives here. The service never trusts a connector response as
 * proof: mutations are re-verified against independently re-read live state.
 */
export class WordPressService {
  private readonly authz: AuthorizationService;
  private readonly nonceStore: NonceStore;
  private readonly tokenTtlMs: number;
  private readonly defaultScopes: readonly WpScope[];
  private readonly maxSkewSeconds: number;

  constructor(private readonly deps: WordPressServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.nonceStore = deps.nonceStore ?? new InMemoryNonceStore();
    this.tokenTtlMs = deps.tokenTtlMs ?? PAIRING_TOKEN_TTL_MS;
    this.defaultScopes = deps.defaultScopes ?? WP_FULL_SCOPES;
    this.maxSkewSeconds = deps.maxSkewSeconds ?? 300;
  }

  // ── Connection resolution ───────────────────────────────────────────────────

  /**
   * Resolve exactly ONE connected WordPress connection for this principal.
   * Never silently guesses: ambiguity → REQUIRES_INPUT, none → CONNECTION_REQUIRED.
   */
  async resolveConnection(principal: Principal, selector: ConnectionSelector): Promise<ResolvedConnection> {
    const ctx = tenantCtx(principal);
    let connection: ConnectionFullRow | undefined;

    if (selector.connectionId) {
      connection = await this.deps.wpConnections.getFull(ctx, selector.connectionId);
      if (!connection) throw Errors.notFound(`WordPress connection '${selector.connectionId}' not found`);
    } else if (selector.websiteId) {
      const matches = (await this.deps.wpConnections.findByWebsite(ctx, selector.websiteId)).filter(
        (c) => c.status === "CONNECTED",
      );
      if (matches.length === 0) {
        throw Errors.connectionRequired("wordpress", `Website '${selector.websiteId}' has no connected WordPress site`);
      }
      if (matches.length > 1) {
        throw Errors.requiresInput("Multiple WordPress connections exist for this website; specify connectionId", {
          connectionIds: matches.map((c) => c.id),
        });
      }
      connection = matches[0]!;
    } else {
      throw Errors.requiresInput("A connectionId or websiteId is required to select a WordPress site");
    }

    if (!connection) throw Errors.notFound("WordPress connection not found");
    if (connection.status === "PAIRING") {
      throw Errors.connectionRequired("wordpress", "WordPress pairing has not been completed yet");
    }
    if (connection.status !== "CONNECTED") {
      throw Errors.connectionRevoked(`WordPress connection is ${connection.status}`);
    }
    if (!connection.credential_id) {
      throw Errors.connectionRevoked("WordPress connection has no credential");
    }
    const siteUrl = typeof connection.account?.siteUrl === "string" ? connection.account.siteUrl : undefined;
    if (!siteUrl) throw Errors.internal("WordPress connection missing siteUrl");

    const secret = await this.deps.vault.reveal(connection.credential_id, principal.organizationId);
    if (!secret) throw Errors.connectionRevoked("WordPress connector credential is unavailable");

    const capabilities = Array.isArray(connection.account?.capabilities)
      ? (connection.account.capabilities as unknown[]).filter((c): c is string => typeof c === "string")
      : [];
    return { connection, siteUrl, secret, scopes: connection.scopes, capabilities };
  }

  /** Deterministic capability gate (§ frozen contract): CAPABILITY_NOT_SUPPORTED. */
  private assertCapability(resolved: ResolvedConnection, capability: string): void {
    if (!resolved.capabilities.includes(capability)) {
      throw Errors.capabilityNotSupported(
        `Connector did not advertise capability '${capability}'`,
        { details: { capability, advertised: resolved.capabilities } },
      );
    }
  }

  // ── Read operations ─────────────────────────────────────────────────────────

  async getSiteInfo(resolved: ResolvedConnection): Promise<ConnectorSiteInfo> {
    const data = await this.deps.client.call({
      connectionId: resolved.connection.id,
      siteUrl: resolved.siteUrl,
      secret: resolved.secret,
      op: "site.info",
    });
    return ConnectorSiteInfoSchema.parse(data);
  }

  async getHealth(resolved: ResolvedConnection): Promise<ConnectorHealth> {
    const data = await this.deps.client.call({
      connectionId: resolved.connection.id,
      siteUrl: resolved.siteUrl,
      secret: resolved.secret,
      op: "health.check",
    });
    return ConnectorHealthSchema.parse(data);
  }

  /** Verify connectivity by an authenticated, signature-verified round-trip. */
  async testConnection(
    principal: Principal,
    selector: ConnectionSelector,
  ): Promise<{ connected: boolean; site: ConnectorSiteInfo }> {
    const resolved = await this.resolveConnection(principal, selector);
    try {
      const site = await this.getSiteInfo(resolved);
      await this.deps.wpConnections.markVerified(tenantCtx(principal), resolved.connection.id, { ok: true });
      return { connected: true, site };
    } catch (e) {
      await this.deps.wpConnections.markVerified(tenantCtx(principal), resolved.connection.id, {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  async diagnose(
    principal: Principal,
    selector: ConnectionSelector,
  ): Promise<{ site: ConnectorSiteInfo; summary: ReturnType<typeof summarizeHealth>; findings: Finding[] }> {
    const resolved = await this.resolveConnection(principal, selector);
    const [site, health] = await Promise.all([this.getSiteInfo(resolved), this.getHealth(resolved)]);
    return { site, summary: summarizeHealth(health), findings: deriveFindings(health) };
  }

  async planRepairs(
    principal: Principal,
    selector: ConnectionSelector,
  ): Promise<{ findings: Finding[]; plan: RepairPlan }> {
    const resolved = await this.resolveConnection(principal, selector);
    const health = await this.getHealth(resolved);
    const findings = deriveFindings(health);
    return { findings, plan: buildRepairPlan(findings) };
  }

  // ── Mutation ──────────────────────────────────────────────────────────────

  /** Apply a single allowlisted repair action. Mutation — callers gate approval. */
  async applyRepair(
    resolved: ResolvedConnection,
    input: { action: string; params?: Record<string, unknown> },
  ): Promise<ConnectorRepairResult> {
    if (!isRepairAction(input.action)) {
      throw Errors.validation(`Unknown or disallowed repair action '${input.action}'`);
    }
    this.assertCapability(resolved, "repair.apply");
    if (!resolved.scopes.includes("wp.repair")) {
      throw Errors.scopeRequired(["wp.repair"]);
    }
    const paramsSchema = REPAIR_ACTION_PARAMS[input.action];
    const params = paramsSchema.parse(input.params ?? {});
    const data = await this.deps.client.call({
      connectionId: resolved.connection.id,
      siteUrl: resolved.siteUrl,
      secret: resolved.secret,
      op: "repair.apply",
      params: { action: input.action, params },
    });
    return ConnectorRepairResultSchema.parse(data);
  }

  /**
   * Independently verify that a repair achieved its goal by re-reading live
   * health — NEVER by trusting the repair response. Returns the fresh status.
   */
  async verifyRepair(
    resolved: ResolvedConnection,
    checkId: string,
  ): Promise<{ verified: boolean; checkId: string; health: ConnectorHealth }> {
    const health = await this.getHealth(resolved);
    return { verified: isCheckResolved(checkId, health), checkId, health };
  }

  // ── Pairing (dashboard side) ──────────────────────────────────────────────

  async beginPairing(
    principal: Principal,
    input: { websiteId: string },
  ): Promise<{ connectionId: string; token: string; expiresAt: string; siteUrl: string }> {
    this.authz.requirePermission(principal, "wordpress.connect");
    const ctx = tenantCtx(principal);
    const website = await this.deps.websites.get(ctx, input.websiteId);
    if (!website) throw Errors.notFound(`Website '${input.websiteId}' not found`);

    const connection = await this.deps.wpConnections.createPairing(ctx, {
      websiteId: website.id,
      siteUrl: website.url,
    });
    const token = generatePairingToken(this.tokenTtlMs);
    await this.deps.pairing.create(ctx, {
      websiteId: website.id,
      connectionId: connection.id,
      siteUrl: website.url,
      tokenHash: token.tokenHash,
      expiresAt: token.expiresAt,
    });
    // The plaintext token is returned exactly once and never persisted/logged.
    return {
      connectionId: connection.id,
      token: token.token,
      expiresAt: token.expiresAt.toISOString(),
      siteUrl: website.url,
    };
  }

  // ── Pairing (connector side — owner path, no principal) ────────────────────

  /**
   * Complete pairing: the connector presents the one-time token. We atomically
   * consume it, mint a durable connector secret, store it (tenant-AAD-bound), and
   * activate the connection. The secret is returned to the connector ONCE.
   */
  async completePairing(input: {
    token: unknown;
    site: {
      connectorVersion: string;
      wpVersion?: string;
      phpVersion?: string;
      siteIdentity?: string;
      capabilities?: readonly string[];
    };
  }): Promise<{
    connectionId: string;
    secret: string;
    protocolVersion: string;
    scopes: readonly string[];
    capabilities: readonly string[];
  }> {
    if (!isWellFormedPairingToken(input.token)) {
      throw Errors.unauthorized("Malformed pairing token");
    }
    const tokenHash = hashPairingToken(input.token);
    const consumed = await this.deps.connectorAdmin.consumePairing(tokenHash);
    if (!consumed.connectionId) {
      throw Errors.internal("Pairing session is missing its connection reference");
    }

    const secret = randomBytes(32).toString("base64url");
    const credentialId = await this.deps.vault.store_({
      organizationId: consumed.organizationId,
      ref: credentialRef(consumed.connectionId),
      secret,
    });

    // Capabilities are negotiated: honor what the connector advertised, filtered
    // to the known set; default to the full set if it advertised none.
    const advertised = input.site.capabilities ?? DEFAULT_CAPABILITIES;
    const capabilities = advertised.filter((c) => (KNOWN_CAPABILITIES as readonly string[]).includes(c));

    await this.deps.connectorAdmin.activateConnection({
      connectionId: consumed.connectionId,
      organizationId: consumed.organizationId,
      credentialId,
      scopes: this.defaultScopes,
      account: {
        siteUrl: consumed.siteUrl,
        capabilities,
        ...(input.site.wpVersion ? { wpVersion: input.site.wpVersion } : {}),
        ...(input.site.phpVersion ? { phpVersion: input.site.phpVersion } : {}),
        ...(input.site.siteIdentity ? { siteIdentity: input.site.siteIdentity } : {}),
      },
      connectorVersion: input.site.connectorVersion,
    });

    return {
      connectionId: consumed.connectionId,
      secret,
      protocolVersion: PROTOCOL_VERSION,
      scopes: this.defaultScopes,
      capabilities,
    };
  }

  /**
   * Authenticate a connector-signed inbound request (e.g. heartbeat) and record
   * the heartbeat. Verifies the HMAC signature against the connection's secret
   * with replay protection — there is no bypass for an unsigned heartbeat.
   */
  async handleHeartbeat(input: {
    connectionId: string;
    method: string;
    path: string;
    headers: Record<string, string | string[] | undefined>;
    rawBody: string;
    connectorVersion?: string;
  }): Promise<{ ok: true }> {
    if (!UUID_RE.test(input.connectionId)) throw Errors.unauthorized("Unknown connection");
    const auth = await this.deps.connectorAdmin.getConnectorAuth(input.connectionId);
    if (!auth || !auth.credentialId) throw Errors.unauthorized("Unknown connection");
    if (auth.status !== "CONNECTED") throw Errors.connectionRevoked(`Connection is ${auth.status}`);

    const secret = await this.deps.vault.reveal(auth.credentialId, auth.organizationId);
    if (!secret) throw Errors.unauthorized("Connection credential unavailable");

    await verifyRequest({
      secret,
      method: input.method,
      path: input.path,
      headers: input.headers,
      rawBody: input.rawBody,
      nonceStore: this.nonceStore,
      maxSkewSeconds: this.maxSkewSeconds,
    });

    await this.deps.connectorAdmin.recordHeartbeat({
      connectionId: auth.id,
      organizationId: auth.organizationId,
      ...(input.connectorVersion ? { connectorVersion: input.connectorVersion } : {}),
    });
    return { ok: true };
  }
}
