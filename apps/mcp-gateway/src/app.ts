import express, { type Express, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
} from "@super-mcp/auth";
import { Logger, toAppError } from "@super-mcp/core";
import { redact } from "@super-mcp/security";
import { ProviderRegistry, ToolExecutor, type ToolRegistry } from "@super-mcp/registry";
import { loadGatewayConfig, type GatewayConfig } from "./config.js";
import { createAuthMiddleware, type AuthedRequest } from "./auth-middleware.js";
import { buildMcpServer, createSystemRegistry } from "./mcp-server.js";
import { defaultPrincipalResolver, type PrincipalResolver } from "./principal.js";

export interface AppDeps {
  readonly config?: GatewayConfig;
  readonly logger?: Logger;
  readonly registry?: ToolRegistry;
  readonly providers?: ProviderRegistry;
  readonly executor?: ToolExecutor;
  readonly resolvePrincipal?: PrincipalResolver;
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
  app.use(express.json({ limit: "4mb" }));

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
  app.get("/ready", (_req, res) =>
    res.json({ status: "ready", authEnabled: config.auth.enabled }),
  );
  app.get("/version", (_req, res) =>
    res.json({ product: "Super MCP", component: "mcp-gateway", version: "0.1.0" }),
  );

  // ── MCP endpoint (Streamable HTTP, §48) ────────────────────────────────────
  const authMiddleware = createAuthMiddleware(config);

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
