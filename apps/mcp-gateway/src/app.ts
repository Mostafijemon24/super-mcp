import express, { type Express, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
} from "@super-mcp/auth";
import { Logger, toAppError } from "@super-mcp/core";
import { redact } from "@super-mcp/security";
import { ProviderRegistry, ToolExecutor, type ToolRegistry } from "@super-mcp/registry";
import type { WordPressService } from "@super-mcp/wordpress";
import type { ConnectionManager } from "@super-mcp/connections";
import type { GoogleAdsService } from "@super-mcp/google-ads";
import type { MetaAdsService } from "@super-mcp/meta-ads";
import type { GitHubService } from "@super-mcp/github";
import type { AwsService } from "@super-mcp/aws";
import type { CloudflareService } from "@super-mcp/cloudflare";
import { SEARCH_CONSOLE_OAUTH_SCOPE, type SeoService } from "@super-mcp/seo";
import type { Principal } from "@super-mcp/authorization";
import { loadGatewayConfig, type GatewayConfig } from "./config.js";
import { createAuthMiddleware, type AuthedRequest } from "./auth-middleware.js";
import { buildMcpServer, createSystemRegistry } from "./mcp-server.js";
import { defaultPrincipalResolver, type PrincipalResolver } from "./principal.js";
import { defaultConnectorRateLimit, type ConnectorRateLimit } from "./rate-limit.js";

export interface AppDeps {
  readonly config?: GatewayConfig;
  readonly logger?: Logger;
  readonly registry?: ToolRegistry;
  readonly providers?: ProviderRegistry;
  readonly executor?: ToolExecutor;
  readonly resolvePrincipal?: PrincipalResolver;
  /** When set, mounts the connector pairing + heartbeat endpoints (§8). */
  readonly wordpress?: { readonly service: WordPressService };
  /** When set, mounts the Google Ads OAuth connection endpoints (Phase 9). */
  readonly googleAds?: {
    readonly service: GoogleAdsService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** When set, mounts the Search Console OAuth connection endpoints (Phase 10). */
  readonly searchConsole?: {
    readonly service: SeoService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** When set, mounts the Meta Ads OAuth connection endpoints (Phase 11). */
  readonly metaAds?: {
    readonly service: MetaAdsService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** When set, mounts the GitHub App installation connection endpoints (Phase 12). */
  readonly github?: {
    readonly service: GitHubService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** When set, mounts AWS role-assumption connection endpoints (Phase 13). */
  readonly aws?: {
    readonly service: AwsService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** When set, mounts Cloudflare API-token connection endpoints (Phase 13). */
  readonly cloudflare?: {
    readonly service: CloudflareService;
    readonly connections: ConnectionManager;
    readonly resolvePrincipal: PrincipalResolver;
  };
  /** Edge rate limiters for connector endpoints (defaults applied when omitted). */
  readonly connectorRateLimit?: ConnectorRateLimit;
  /** Real dependency check. Omitted probes stay unavailable. */
  readonly readiness?: () => Promise<{ readiness: "ready" | "unavailable"; state: string }>;
}

async function defaultUnavailable(): Promise<{ readiness: "unavailable"; state: "UNAVAILABLE" }> {
  return { readiness: "unavailable", state: "UNAVAILABLE" };
}

/** Request augmented with the exact raw body bytes (needed for HMAC verification). */
interface RawBodyRequest extends Request {
  rawBody?: string;
}

export function createApp(deps: AppDeps = {}): Express {
  const config = deps.config ?? loadGatewayConfig();
  const logger =
    deps.logger ?? new Logger({ base: { service: "mcp-gateway" }, redact });
  const registry = deps.registry ?? createSystemRegistry(config);
  const providers = deps.providers ?? new ProviderRegistry();
  const executor = deps.executor ?? new ToolExecutor({ registry, providers });
  const resolvePrincipal = deps.resolvePrincipal ?? defaultPrincipalResolver;
  const app = express();
  // Honor X-Forwarded-For only when explicitly behind a trusted proxy, so client
  // IPs used for rate limiting cannot be trivially spoofed otherwise.
  if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY);
  app.use((req, res, next) => {
    if (req.path === "/mcp" || req.path.startsWith("/mcp/")) {
      next();
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    next();
  });
  app.use(
    express.json({
      limit: "4mb",
      // Capture the exact bytes so connector HMAC verification hashes the same
      // payload express parsed (re-serialization would change the digest).
      verify: (req, _res, buf) => {
        (req as unknown as RawBodyRequest).rawBody = buf.toString("utf8");
      },
    }),
  );

  // ── Discovery / metadata (§15, §16) ───────────────────────────────────────
  app.get("/.well-known/oauth-protected-resource", (_req: Request, res: Response) => {
    const authorizationServers = config.auth.enabled
      ? [config.auth.issuer]
      : [config.publicBaseUrl];
    res.json(
      buildProtectedResourceMetadata({
        resource: config.resource,
        authorizationServers,
        scopesSupported: config.supportedScopes,
      }),
    );
  });

  app.get("/.well-known/oauth-authorization-server", (_req: Request, res: Response) => {
    if (!config.auth.enabled) {
      res.status(404).json({
        error: "not_configured",
        error_description:
          "This MCP server delegates authorization to an external server; configure AUTH_ISSUER.",
      });
      return;
    }
    res.json(
      buildAuthorizationServerMetadata({
        issuer: config.auth.issuer,
        authorizationEndpoint: config.auth.authorizationEndpoint,
        tokenEndpoint: config.auth.tokenEndpoint,
        jwksUri: config.auth.jwksUri,
        ...(config.auth.revocationEndpoint
          ? { revocationEndpoint: config.auth.revocationEndpoint }
          : {}),
        scopesSupported: config.supportedScopes,
      }),
    );
  });

  // ── Self-diagnostics (§169) ────────────────────────────────────────────────
  app.get("/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/ready", async (_req, res) => {
    const report = await (deps.readiness ?? defaultUnavailable)();
    const ready = report.readiness === "ready";
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "unavailable",
      state: report.state,
      authEnabled: config.auth.enabled,
    });
  });
  app.get("/version", (_req, res) =>
    res.json({ product: "Super MCP", component: "mcp-gateway", version: "0.1.0" }),
  );

  // ── Connector endpoints (§8) ───────────────────────────────────────────────
  // These are authenticated by the one-time pairing token / HMAC signature, NOT
  // by the OAuth resource-server middleware (the caller is a connector, not a
  // user session). Tokens and secrets are never logged.
  if (deps.wordpress) {
    const wp = deps.wordpress.service;
    const rl = deps.connectorRateLimit ?? defaultConnectorRateLimit();

    const rateLimited = (res: Response, retryAfterSeconds: number, message: string): void => {
      res
        .status(429)
        .set("Retry-After", String(retryAfterSeconds))
        .json({ code: "RATE_LIMITED", message, retryAfterSeconds });
    };

    app.post("/connector/v1/pair", async (req: Request, res: Response) => {
      const ip = req.ip ?? "unknown";
      const blocked = rl.pairingFailures.blockedFor(ip);
      if (blocked > 0) {
        rateLimited(res, blocked, "Too many failed pairing attempts; try again later");
        return;
      }
      const decision = rl.pairing.take(ip);
      if (!decision.allowed) {
        rateLimited(res, decision.retryAfterSeconds, "Pairing rate limit exceeded");
        return;
      }
      try {
        const body = (req.body ?? {}) as { token?: unknown; site?: Record<string, unknown> };
        const site = (body.site ?? {}) as { connectorVersion?: string } & Record<string, unknown>;
        const result = await wp.completePairing({
          token: body.token,
          site: {
            connectorVersion: String(site.connectorVersion ?? "unknown"),
            ...(typeof site.wpVersion === "string" ? { wpVersion: site.wpVersion } : {}),
            ...(typeof site.phpVersion === "string" ? { phpVersion: site.phpVersion } : {}),
            ...(typeof site.siteIdentity === "string" ? { siteIdentity: site.siteIdentity } : {}),
            ...(Array.isArray(site.capabilities)
              ? { capabilities: site.capabilities.filter((c): c is string => typeof c === "string") }
              : {}),
          },
        });
        rl.pairingFailures.reset(ip); // successful pairing clears the failure counter
        res.json(result);
      } catch (e) {
        rl.pairingFailures.record(ip); // count auth/validation failures toward throttle
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connector/v1/heartbeat", async (req: Request, res: Response) => {
      try {
        const headers = req.headers as Record<string, string | string[] | undefined>;
        const connectionId =
          (req.get("x-smcp-connection") ?? req.get("x-smcp-connection-id") ?? "").trim();
        const decision = rl.heartbeat.take(connectionId || (req.ip ?? "unknown"));
        if (!decision.allowed) {
          rateLimited(res, decision.retryAfterSeconds, "Heartbeat rate limit exceeded");
          return;
        }
        if (!connectionId) {
          res.status(401).json({ code: "UNAUTHORIZED", message: "missing connection id" });
          return;
        }
        const rawBody = (req as RawBodyRequest).rawBody ?? JSON.stringify(req.body ?? {});
        const body = (req.body ?? {}) as { connectorVersion?: string };
        const result = await wp.handleHeartbeat({
          connectionId,
          method: "POST",
          path: "/connector/v1/heartbeat",
          headers,
          rawBody,
          ...(typeof body.connectorVersion === "string" ? { connectorVersion: body.connectorVersion } : {}),
        });
        res.json(result);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  // ── MCP endpoint (Streamable HTTP, §48) ────────────────────────────────────
  const authMiddleware = createAuthMiddleware(config);

  // ── Google Ads OAuth connection endpoints (Phase 9, §4) ────────────────────
  // Minimal connect/list/select/disconnect surface (§53 — no UI overbuild). The
  // OAuth callback is validated by the single-use `state`; all other endpoints
  // require an authenticated principal. Tokens/codes are never logged.
  if (deps.googleAds) {
    const ga = deps.googleAds;

    const authedPrincipal = async (
      req: AuthedRequest,
      res: Response,
    ): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await ga.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };

    app.post("/connections/google-ads/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await authedPrincipal(req, res);
      if (!principal) return;
      try {
        const result = await ga.connections.beginConnection({
          providerId: "google-ads",
          organizationId: principal.organizationId,
          userId: principal.userId,
        });
        res.json(result);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/google-ads/callback", async (req: Request, res: Response) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !state) {
        res.status(400).json({ code: "VALIDATION", message: "missing code or state" });
        return;
      }
      try {
        const connection = await ga.connections.completeConnection({ state, code });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/google-ads", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await authedPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await ga.service.listConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/google-ads/:id/select", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await authedPrincipal(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as { customerId?: unknown };
      if (typeof body.customerId !== "string") {
        res.status(400).json({ code: "VALIDATION", message: "customerId required" });
        return;
      }
      try {
        res.json(await ga.service.selectCustomer(principal, String(req.params.id), body.customerId));
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/google-ads/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await authedPrincipal(req, res);
      if (!principal) return;
      try {
        await ga.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  // ── Search Console OAuth connection endpoints (Phase 10, §23) ──────────────
  // Minimal connect/list/select/disconnect surface. Reuses the SAME OAuth
  // ConnectionManager subsystem as Google Ads (different provider id + scope) —
  // no second Google auth system (§46). Tokens/codes are never logged.
  if (deps.searchConsole) {
    const sc = deps.searchConsole;
    const scPrincipal = async (req: AuthedRequest, res: Response): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await sc.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };

    app.post("/connections/google-search-console/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await scPrincipal(req, res);
      if (!principal) return;
      try {
        res.json(
          await sc.connections.beginConnection({
            providerId: "google-search-console",
            organizationId: principal.organizationId,
            userId: principal.userId,
            scopes: [SEARCH_CONSOLE_OAUTH_SCOPE],
          }),
        );
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/google-search-console/callback", async (req: Request, res: Response) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !state) {
        res.status(400).json({ code: "VALIDATION", message: "missing code or state" });
        return;
      }
      try {
        const connection = await sc.connections.completeConnection({ state, code });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/google-search-console", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await scPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await sc.service.listScConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/google-search-console/:id/select", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await scPrincipal(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as { propertyUrl?: unknown };
      if (typeof body.propertyUrl !== "string") {
        res.status(400).json({ code: "VALIDATION", message: "propertyUrl required" });
        return;
      }
      try {
        res.json(await sc.service.selectProperty(principal, String(req.params.id), body.propertyUrl));
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/google-search-console/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await scPrincipal(req, res);
      if (!principal) return;
      try {
        await sc.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  // ── Meta Ads OAuth connection endpoints (Phase 11, §4) ─────────────────────
  // Minimal connect/list/select/disconnect surface. Reuses the SAME OAuth
  // ConnectionManager subsystem as Google Ads / Search Console (different provider
  // id + token model) — no second Meta auth system (§3). Tokens/codes are never
  // logged.
  if (deps.metaAds) {
    const meta = deps.metaAds;
    const metaPrincipal = async (req: AuthedRequest, res: Response): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await meta.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };

    app.post("/connections/meta-ads/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await metaPrincipal(req, res);
      if (!principal) return;
      try {
        res.json(
          await meta.connections.beginConnection({
            providerId: "meta-ads",
            organizationId: principal.organizationId,
            userId: principal.userId,
          }),
        );
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/meta-ads/callback", async (req: Request, res: Response) => {
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !state) {
        res.status(400).json({ code: "VALIDATION", message: "missing code or state" });
        return;
      }
      try {
        const connection = await meta.connections.completeConnection({ state, code });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/meta-ads", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await metaPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await meta.service.listConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/meta-ads/:id/select", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await metaPrincipal(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as { adAccountId?: unknown };
      if (typeof body.adAccountId !== "string") {
        res.status(400).json({ code: "VALIDATION", message: "adAccountId required" });
        return;
      }
      try {
        res.json(await meta.service.selectAdAccount(principal, String(req.params.id), body.adAccountId));
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/meta-ads/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await metaPrincipal(req, res);
      if (!principal) return;
      try {
        await meta.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  // ── GitHub App installation connection endpoints (Phase 12, §4) ─────────────
  // Minimal connect/callback/list/disconnect surface. Reuses the SAME OAuth
  // ConnectionManager subsystem (different provider id + GitHub App token model) —
  // no second GitHub auth system (§4). The callback carries `installation_id`
  // (not a `code`) per GitHub's App installation flow. Tokens/keys are never logged.
  if (deps.github) {
    const gh = deps.github;
    const ghPrincipal = async (req: AuthedRequest, res: Response): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await gh.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };

    app.post("/connections/github/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await ghPrincipal(req, res);
      if (!principal) return;
      try {
        res.json(
          await gh.connections.beginConnection({
            providerId: "github",
            organizationId: principal.organizationId,
            userId: principal.userId,
          }),
        );
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/github/callback", async (req: Request, res: Response) => {
      // GitHub's App installation flow returns `installation_id` (+ setup_action),
      // not an OAuth `code`. The single-use `state` binds it to the pending request.
      const installationId = typeof req.query.installation_id === "string" ? req.query.installation_id : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!installationId || !state) {
        res.status(400).json({ code: "VALIDATION", message: "missing installation_id or state" });
        return;
      }
      try {
        const connection = await gh.connections.completeConnection({ state, code: installationId });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.get("/connections/github", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await ghPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await gh.service.listConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });

    app.post("/connections/github/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await ghPrincipal(req, res);
      if (!principal) return;
      try {
        await gh.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  if (deps.aws) {
    const aws = deps.aws;
    const awsPrincipal = async (req: AuthedRequest, res: Response): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await aws.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };
    app.post("/connections/aws/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await awsPrincipal(req, res);
      if (!principal) return;
      try {
        res.json(await aws.connections.beginConnection({ providerId: "aws", organizationId: principal.organizationId, userId: principal.userId }));
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.get("/connections/aws/callback", (_req: Request, res: Response) => {
      res.status(400).json({ code: "VALIDATION", message: "submit roleArn with POST /connections/aws/complete" });
    });
    app.post("/connections/aws/complete", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await awsPrincipal(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as { state?: unknown; roleArn?: unknown; regions?: unknown; services?: unknown };
      if (typeof body.state !== "string" || typeof body.roleArn !== "string") {
        res.status(400).json({ code: "VALIDATION", message: "state and roleArn are required" });
        return;
      }
      const code = JSON.stringify({
        roleArn: body.roleArn,
        ...(Array.isArray(body.regions) ? { regions: body.regions } : {}),
        ...(Array.isArray(body.services) ? { services: body.services } : {}),
      });
      try {
        const connection = await aws.connections.completeConnection({ state: body.state, code });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.get("/connections/aws", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await awsPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await aws.service.listConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.post("/connections/aws/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await awsPrincipal(req, res);
      if (!principal) return;
      try {
        await aws.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  if (deps.cloudflare) {
    const cf = deps.cloudflare;
    const cfPrincipal = async (req: AuthedRequest, res: Response): Promise<Principal | undefined> => {
      if (!req.claims) {
        res.status(401).json({ error: "invalid_token" });
        return undefined;
      }
      try {
        return await cf.resolvePrincipal(req.claims);
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
        return undefined;
      }
    };
    app.post("/connections/cloudflare/begin", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await cfPrincipal(req, res);
      if (!principal) return;
      try {
        res.json(await cf.connections.beginConnection({ providerId: "cloudflare", organizationId: principal.organizationId, userId: principal.userId }));
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.get("/connections/cloudflare/callback", (_req: Request, res: Response) => {
      res.status(400).json({ code: "VALIDATION", message: "submit the API token with POST /connections/cloudflare/complete" });
    });
    app.post("/connections/cloudflare/complete", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await cfPrincipal(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as { state?: unknown; token?: unknown };
      if (typeof body.state !== "string" || typeof body.token !== "string") {
        res.status(400).json({ code: "VALIDATION", message: "state and token are required" });
        return;
      }
      try {
        const connection = await cf.connections.completeConnection({ state: body.state, code: body.token });
        res.json({ connectionId: connection.id, status: connection.status });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.get("/connections/cloudflare", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await cfPrincipal(req, res);
      if (!principal) return;
      try {
        res.json({ connections: await cf.service.listConnections(principal) });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
    app.post("/connections/cloudflare/:id/disconnect", authMiddleware, async (req: AuthedRequest, res: Response) => {
      const principal = await cfPrincipal(req, res);
      if (!principal) return;
      try {
        await cf.connections.disconnect(String(req.params.id), principal.organizationId);
        res.json({ disconnected: true });
      } catch (e) {
        const err = toAppError(e);
        res.status(err.status).json(err.toJSON());
      }
    });
  }

  app.post("/mcp", authMiddleware, async (req: AuthedRequest, res: Response) => {
    if (!req.claims) {
      res.status(401).json({ error: "invalid_token" });
      return;
    }
    // Resolve the trusted principal (membership → role) before any tool runs (§5, §28).
    let principal;
    try {
      principal = await resolvePrincipal(req.claims);
    } catch (e) {
      const err = toAppError(e);
      res.status(err.status === 401 ? 401 : 403).json(err.toJSON());
      return;
    }

    const server = buildMcpServer(config, {
      registry,
      executor,
      ctx: { principal, claims: req.claims },
    });
    // Stateless mode: one transport+server per request (horizontally scalable, §184).
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      logger.error("mcp request failed", { error: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  // Stateless server does not support GET (server-initiated SSE) or DELETE.
  const methodNotAllowed = (_req: Request, res: Response) =>
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed in stateless mode" },
      id: null,
    });
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  return app;
}
