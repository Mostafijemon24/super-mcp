import { z } from "zod";
import { AppError, ConnectionStatus, Errors } from "@super-mcp/core";
import {
  OAuthConnectionProvider,
  type AuthorizationRedirect,
  type BuildAuthorizationInput,
  type ConnectionAccount,
  type HealthResult,
  type OAuthProviderConfig,
  type TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import {
  GOOGLE_OAUTH,
  SEARCH_CONSOLE_API_HOST,
  SEARCH_CONSOLE_OAUTH_SCOPE,
  SEARCH_CONSOLE_PROVIDER_ID,
} from "./scopes.js";

/**
 * Google Search Console provider (§23–§28). Shape B (OAuth/API). It REUSES the
 * generic OAuth infrastructure (`OAuthConnectionProvider`, `ConnectionManager`,
 * `CredentialVault`) — it does NOT create a second Google auth system (§46). Its
 * API client is separate from the Google Ads client by design.
 */

// ── Error normalization (§47) ────────────────────────────────────────────────

export function normalizeGoogleError(status: number, body: unknown, provider: string): AppError {
  const details: Record<string, unknown> = { provider, status };
  const message =
    (typeof body === "object" && body !== null && "error" in body
      ? (body as { error?: { message?: string } }).error?.message
      : undefined) ?? `${provider} request failed (${status})`;
  if (status === 401) return Errors.connectionRevoked(message, details);
  if (status === 403) return Errors.forbidden(message, { details });
  if (status === 404) return Errors.notFound(message, { details });
  if (status === 429) return Errors.rateLimited(message, { details });
  if (status >= 500) return Errors.providerUnavailable(message, { details });
  if (status >= 400) return Errors.validation(message, details);
  return Errors.remoteError(message, details);
}

// ── Transport (injectable for contract tests) ────────────────────────────────

export interface ScHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}
export interface ScHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface SearchConsoleTransport {
  send(req: ScHttpRequest): Promise<ScHttpResponse>;
}

function createFetchTransport(maxBytes: number): SearchConsoleTransport {
  return {
    async send(req: ScHttpRequest): Promise<ScHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
        redirect: "error",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) throw Errors.remoteError(`Search Console response exceeded ${maxBytes} bytes`);
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

// ── Client ───────────────────────────────────────────────────────────────────

export interface SearchConsoleClientOptions {
  readonly transport?: SearchConsoleTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface SearchAnalyticsBody {
  readonly startDate: string;
  readonly endDate: string;
  readonly dimensions?: readonly string[];
  readonly rowLimit?: number;
  readonly startRow?: number;
  readonly dimensionFilterGroups?: unknown;
}

/**
 * Typed Search Console client. SSRF-locked to the Search Console host; there is
 * NO generic request(url). Each method is a specific, typed call.
 */
export class SearchConsoleClient {
  private readonly transport: SearchConsoleTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;

  constructor(options: SearchConsoleClientOptions = {}) {
    const maxBytes = options.maxResponseBytes ?? 5_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    this.ssrf = { allowHosts: ["searchconsole.googleapis.com"], ...options.ssrf };
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  /** GET /webmasters/v3/sites — the properties this credential can access. */
  async listSites(accessToken: string): Promise<unknown> {
    return this.request({ path: "/webmasters/v3/sites", method: "GET", accessToken });
  }

  /** POST /webmasters/v3/sites/{siteUrl}/searchAnalytics/query */
  async searchAnalytics(accessToken: string, siteUrl: string, body: SearchAnalyticsBody): Promise<unknown> {
    const encoded = encodeURIComponent(siteUrl);
    return this.request({
      path: `/webmasters/v3/sites/${encoded}/searchAnalytics/query`,
      method: "POST",
      accessToken,
      body: JSON.stringify(body),
    });
  }

  private async request(input: {
    path: string;
    method: string;
    accessToken: string;
    body?: string;
  }): Promise<unknown> {
    const url = await assertSafeUrl(SEARCH_CONSOLE_API_HOST + input.path, this.ssrf);
    const headers: Record<string, string> = {
      authorization: `Bearer ${input.accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: ScHttpResponse;
    try {
      res = await this.transport.send({
        url: url.toString(),
        method: input.method,
        headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) throw Errors.timeout(`Search Console did not respond within ${this.timeoutMs}ms`);
      throw Errors.providerUnavailable(`Search Console request failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown;
    try {
      parsed = res.body.length > 0 ? JSON.parse(res.body) : {};
    } catch {
      throw Errors.remoteError("Search Console returned a non-JSON body");
    }
    if (res.status >= 400) throw normalizeGoogleError(res.status, parsed, "google-search-console");
    return parsed;
  }
}

// ── Provider ──────────────────────────────────────────────────────────────────

export const searchConsoleProvider: ProviderDefinition = {
  id: SEARCH_CONSOLE_PROVIDER_ID,
  name: "Google Search Console",
  version: "1.0.0",
  category: "SEO",
  capabilities: ["seo.search_console.read"],
  requiredCredentials: ["google-oauth-refresh-token"],
  documentation: "docs/SEO_SEARCH_CONSOLE.md",
};

export interface SearchConsoleOAuthProviderDeps {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly client: SearchConsoleClient;
  readonly fetchImpl?: typeof fetch;
}

export class SearchConsoleOAuthProvider extends OAuthConnectionProvider {
  private readonly client: SearchConsoleClient;

  constructor(deps: SearchConsoleOAuthProviderDeps) {
    const config: OAuthProviderConfig = {
      id: SEARCH_CONSOLE_PROVIDER_ID,
      displayName: "Google Search Console",
      clientId: deps.clientId,
      ...(deps.clientSecret ? { clientSecret: deps.clientSecret } : {}),
      authorizationEndpoint: GOOGLE_OAUTH.AUTHORIZATION_ENDPOINT,
      tokenEndpoint: GOOGLE_OAUTH.TOKEN_ENDPOINT,
      revocationEndpoint: GOOGLE_OAUTH.REVOCATION_ENDPOINT,
      defaultScopes: [SEARCH_CONSOLE_OAUTH_SCOPE],
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
    super(config);
    this.client = deps.client;
  }

  override buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const base = super.buildAuthorizationUrl(input);
    const url = new URL(base.authorizationUrl);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    return { authorizationUrl: url.toString(), state: base.state };
  }

  async discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount> {
    const sites = parseSites(await this.client.listSites(tokenSet.accessToken));
    const first = sites[0];
    return {
      accountId: first?.siteUrl ?? "unresolved",
      displayName: `${sites.length} Search Console propert${sites.length === 1 ? "y" : "ies"}`,
    };
  }

  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    try {
      const sites = parseSites(await this.client.listSites(tokenSet.accessToken));
      return {
        status: sites.length > 0 ? ConnectionStatus.CONNECTED : ConnectionStatus.DEGRADED,
        checkedAt: new Date().toISOString(),
        ...(sites.length === 0 ? { detail: "No accessible Search Console properties" } : {}),
      };
    } catch (e) {
      return {
        status: ConnectionStatus.ERROR,
        checkedAt: new Date().toISOString(),
        detail: e instanceof Error ? e.message : "health check failed",
      };
    }
  }
}

// ── Property resolution (§25) ─────────────────────────────────────────────────

export interface ScProperty {
  readonly siteUrl: string;
  readonly type: "DOMAIN" | "URL_PREFIX";
  readonly permissionLevel?: string;
}

export function parseSites(data: unknown): ScProperty[] {
  const schema = z.object({
    siteEntry: z
      .array(z.object({ siteUrl: z.string(), permissionLevel: z.string().optional() }))
      .optional(),
  });
  const parsed = schema.safeParse(data);
  if (!parsed.success) return [];
  return (parsed.data.siteEntry ?? []).map((e) => ({
    siteUrl: e.siteUrl,
    type: e.siteUrl.startsWith("sc-domain:") ? ("DOMAIN" as const) : ("URL_PREFIX" as const),
    ...(e.permissionLevel ? { permissionLevel: e.permissionLevel } : {}),
  }));
}

/**
 * Resolve the Search Console property deterministically (§25, §50). Never silently
 * selects: ambiguity → REQUIRES_INPUT, absence → NOT_FOUND. A requested property is
 * validated against the connection's accessible set (IDOR-safe).
 */
export class SearchConsolePropertyResolver {
  static resolve(properties: readonly ScProperty[], requested?: string): ScProperty {
    if (requested) {
      const match = properties.find((p) => p.siteUrl === requested);
      if (!match) throw Errors.notFound(`Search Console property '${requested}' is not accessible`);
      return match;
    }
    if (properties.length === 0) {
      throw Errors.notFound("No accessible Search Console properties");
    }
    if (properties.length > 1) {
      throw Errors.requiresInput("Multiple Search Console properties exist; specify propertyUrl", {
        properties: properties.map((p) => ({ siteUrl: p.siteUrl, type: p.type })),
      });
    }
    return properties[0]!;
  }
}

// ── Reporting (§26–§28): validated query model + normalization ─────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SC_DIMENSIONS = ["query", "page", "country", "device", "date", "searchAppearance"] as const;
export type ScDimension = (typeof SC_DIMENSIONS)[number];
export const SC_MAX_ROWS = 25_000;
export const SC_MAX_RANGE_DAYS = 480; // ~16 months, Search Console's retention

export const SearchAnalyticsInputSchema = z
  .object({
    startDate: z.string().regex(DATE_RE, "startDate must be YYYY-MM-DD"),
    endDate: z.string().regex(DATE_RE, "endDate must be YYYY-MM-DD"),
    dimensions: z.array(z.enum(SC_DIMENSIONS)).max(4).optional(),
    rowLimit: z.number().int().positive().max(SC_MAX_ROWS).optional(),
    startRow: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SearchAnalyticsInput = z.infer<typeof SearchAnalyticsInputSchema>;

/** Validate + build the API body. Never silently alters the requested range (§28). */
export function buildSearchAnalyticsBody(input: SearchAnalyticsInput): SearchAnalyticsBody {
  const parsed = SearchAnalyticsInputSchema.parse(input);
  const start = new Date(parsed.startDate).getTime();
  const end = new Date(parsed.endDate).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) throw Errors.validation("Invalid date in range");
  if (start > end) throw Errors.validation("startDate must be <= endDate");
  const days = (end - start) / 86_400_000;
  if (days > SC_MAX_RANGE_DAYS) throw Errors.validation(`Date range exceeds ${SC_MAX_RANGE_DAYS} days`);
  return {
    startDate: parsed.startDate,
    endDate: parsed.endDate,
    ...(parsed.dimensions ? { dimensions: parsed.dimensions } : {}),
    rowLimit: parsed.rowLimit ?? 1000,
    ...(parsed.startRow !== undefined ? { startRow: parsed.startRow } : {}),
  };
}

export interface ScRow {
  readonly keys: readonly string[];
  readonly clicks: number;
  readonly impressions: number;
  readonly ctr: number;
  readonly position: number;
}

export function parseSearchAnalytics(data: unknown): { rows: ScRow[] } {
  const schema = z.object({
    rows: z
      .array(
        z.object({
          keys: z.array(z.string()).optional(),
          clicks: z.number().optional(),
          impressions: z.number().optional(),
          ctr: z.number().optional(),
          position: z.number().optional(),
        }),
      )
      .optional(),
  });
  const parsed = schema.safeParse(data);
  if (!parsed.success) return { rows: [] };
  const rows = (parsed.data.rows ?? []).map((r) => ({
    keys: r.keys ?? [],
    clicks: r.clicks ?? 0,
    impressions: r.impressions ?? 0,
    ctr: r.ctr ?? 0,
    position: r.position ?? 0,
  }));
  return { rows };
}
