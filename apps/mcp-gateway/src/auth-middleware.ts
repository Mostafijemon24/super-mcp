import type { NextFunction, Request, Response } from "express";
import { AppError, toAppError } from "@super-mcp/core";
import { TokenVerifier, buildWwwAuthenticate, type AccessTokenClaims } from "@super-mcp/auth";
import { resourceMetadataUrl, type GatewayConfig } from "./config.js";

/** Express augmentation carrying verified token claims. */
export interface AuthedRequest extends Request {
  claims?: AccessTokenClaims;
}

function sendChallenge(
  res: Response,
  config: GatewayConfig,
  status: number,
  error: "invalid_token" | "insufficient_scope",
  description: string,
  requiredScopes?: readonly string[],
): void {
  const header = buildWwwAuthenticate({
    resourceMetadataUrl: resourceMetadataUrl(config),
    error,
    errorDescription: description,
    ...(requiredScopes ? { requiredScopes } : {}),
  });
  res.setHeader("WWW-Authenticate", header);
  res.status(status).json({ error, error_description: description });
}

/**
 * MCP authorization middleware (§18, §20).
 *
 * Validates the bearer token on every /mcp request. On failure it emits a
 * standards-compliant `WWW-Authenticate` header pointing at the protected
 * resource metadata, enabling clients to auto-discover the authorization server
 * and begin the OAuth flow — the basis of "one-click" reconnection.
 */
export function createAuthMiddleware(config: GatewayConfig) {
  const verifier = config.auth.enabled
    ? new TokenVerifier({
        issuer: config.auth.issuer,
        resource: config.resource,
        jwksUri: config.auth.jwksUri,
      })
    : undefined;

  return async function authMiddleware(
    req: AuthedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const header = req.header("authorization");
    const token = header?.toLowerCase().startsWith("bearer ")
      ? header.slice(7).trim()
      : undefined;

    if (!token) {
      sendChallenge(res, config, 401, "invalid_token", "Missing bearer token");
      return;
    }

    if (!verifier) {
      // No authorization server configured. We refuse rather than silently
      // allowing unauthenticated access (RULE 3), and point the client at the
      // (unconfigured) discovery document so misconfiguration is visible.
      sendChallenge(
        res,
        config,
        401,
        "invalid_token",
        "Authorization server not configured on this MCP deployment",
      );
      return;
    }

    try {
      req.claims = await verifier.verify(token);
      next();
    } catch (e) {
      const err: AppError = toAppError(e);
      sendChallenge(res, config, 401, "invalid_token", err.message);
    }
  };
}
