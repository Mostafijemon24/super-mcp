import { Logger } from "@super-mcp/core";
import { redact } from "@super-mcp/security";
import { createApp } from "./app.js";
import { loadGatewayConfig } from "./config.js";
import { createSystemRegistry } from "./mcp-server.js";
import { buildWordPressGateway, isWordPressConfigured } from "./wordpress.js";

const config = loadGatewayConfig();
const logger = new Logger({
  level: (process.env.LOG_LEVEL as "info" | undefined) ?? "info",
  base: { service: "mcp-gateway" },
  redact,
});

// Compose the WordPress vertical when a database + master key are configured.
const app = isWordPressConfigured()
  ? (() => {
      const wp = buildWordPressGateway(createSystemRegistry(config));
      logger.info("WordPress vertical enabled (provider + tools + connector endpoints)");
      return createApp({
        config,
        logger,
        registry: wp.registry,
        providers: wp.providers,
        executor: wp.executor,
        resolvePrincipal: wp.resolvePrincipal,
        wordpress: { service: wp.service },
      });
    })()
  : createApp({ config, logger });

app.listen(config.port, () => {
  logger.info("Super MCP gateway listening", {
    port: config.port,
    publicBaseUrl: config.publicBaseUrl,
    authEnabled: config.auth.enabled,
  });
  if (!config.auth.enabled) {
    logger.warn(
      "Authorization server not configured — /mcp will reject all requests with a discovery challenge. Set AUTH_ISSUER, AUTH_JWKS_URI, AUTH_AUTHORIZATION_ENDPOINT, AUTH_TOKEN_ENDPOINT.",
    );
  }
});
