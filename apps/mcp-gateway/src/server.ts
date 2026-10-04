import { Logger } from "@super-mcp/core";
import { AuthIdentityStore, Database, MembershipRepository } from "@super-mcp/database";
import { resolveRuntimeEnvironment } from "@super-mcp/operations";
import { redact } from "@super-mcp/security";
import { createApp, type AppDeps } from "./app.js";
import { loadGatewayConfig } from "./config.js";
import { createReadinessProbe } from "./readiness.js";
import { assertGatewayMayListen, attachProcessShutdown } from "./shutdown.js";
import { createSystemRegistry } from "./mcp-server.js";
import { buildWordPressGateway, isWordPressConfigured } from "./wordpress.js";
import { buildBaseGateway, type BaseGateway } from "./base-gateway.js";
import { buildGoogleAdsVertical, isGoogleAdsConfigured } from "./google-ads.js";
import { buildMetaAdsVertical, isMetaAdsConfigured } from "./meta-ads.js";
import { buildGitHubVertical, isGitHubConfigured, type GitHubVertical } from "./github.js";
import { buildAwsVertical, isAwsConfigured, type AwsVertical } from "./aws.js";
import { buildCloudflareVertical, isCloudflareConfigured } from "./cloudflare.js";
import { buildDeploymentVertical } from "./deployment.js";
import { buildBrowserVertical, isBrowserConfigured } from "./browser.js";
import { buildMediaVertical, isMediaConfigured } from "./media.js";
import { buildFederationVertical, isExternalMcpConfigured } from "./federation.js";
import { buildPlannerVertical, isPlannerConfigured } from "./planner.js";
import { buildSeoVertical, isSeoConfigured } from "./seo.js";
import { createAuthSubjectResolver, createDbPrincipalResolver } from "./principal.js";

const config = loadGatewayConfig();
const logger = new Logger({
  level: (process.env.LOG_LEVEL as "info" | undefined) ?? "info",
  base: { service: "mcp-gateway" },
  redact,
});

const registry = createSystemRegistry(config);
const appDeps: AppDeps = { config, logger };

// Compose the verticals onto ONE shared registry + providers + executor.
let base: BaseGateway | undefined;
const wpConfigured = isWordPressConfigured();
const gaConfigured = isGoogleAdsConfigured();
const seoConfigured = isSeoConfigured();
const metaConfigured = isMetaAdsConfigured();
const githubConfigured = isGitHubConfigured();
const awsConfigured = isAwsConfigured();
let githubVertical: GitHubVertical | undefined;
let awsVertical: AwsVertical | undefined;
const cloudflareConfigured = isCloudflareConfigured();
const browserConfigured = isBrowserConfigured();
const mediaConfigured = isMediaConfigured();
const federationConfigured = isExternalMcpConfigured();
const plannerConfigured = isPlannerConfigured();

if (wpConfigured) {
  const wp = buildWordPressGateway(registry);
  base = wp;
  Object.assign(appDeps, {
    registry: wp.registry,
    providers: wp.providers,
    executor: wp.executor,
    resolvePrincipal: wp.resolvePrincipal,
    wordpress: { service: wp.service },
  });
  logger.info("WordPress vertical enabled (provider + tools + connector endpoints)");
} else {
  logger.warn("LIVE WORDPRESS CREDENTIALS NOT CONFIGURED — WordPress vertical NOT enabled.");
}

if (!wpConfigured && (gaConfigured || seoConfigured || metaConfigured || githubConfigured || awsConfigured || cloudflareConfigured || browserConfigured || mediaConfigured || federationConfigured || plannerConfigured)) {
  base = buildBaseGateway(registry);
  Object.assign(appDeps, {
    registry: base.registry,
    providers: base.providers,
    executor: base.executor,
    resolvePrincipal: base.resolvePrincipal,
  });
}

if (gaConfigured && base) {
  const ga = buildGoogleAdsVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, {
    googleAds: {
      service: ga.service,
      connections: ga.connections,
      resolvePrincipal: base.resolvePrincipal,
    },
  });
  logger.info("Google Ads vertical enabled (OAuth provider + tools + connection endpoints)");
} else {
  logger.warn(
    "LIVE GOOGLE ADS CREDENTIALS NOT CONFIGURED — Google Ads vertical NOT enabled. Set DATABASE_URL, MASTER_ENCRYPTION_KEY, GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_OAUTH_CLIENT_ID to enable.",
  );
}

if (seoConfigured && base) {
  const seo = buildSeoVertical({ registry: base.registry, providers: base.providers });
  if (seo.connections) {
    Object.assign(appDeps, {
      searchConsole: {
        service: seo.service,
        connections: seo.connections,
        resolvePrincipal: base.resolvePrincipal,
      },
    });
  }
  logger.info("SEO vertical enabled (website provider + tools; Search Console/PageSpeed when configured)");
} else {
  logger.warn(
    "SEO vertical NOT enabled — set DATABASE_URL to enable. Search Console needs GOOGLE_OAUTH_CLIENT_ID + MASTER_ENCRYPTION_KEY; PageSpeed needs PAGESPEED_API_KEY (else 'LIVE SEARCH CONSOLE CREDENTIALS NOT CONFIGURED').",
  );
}

if (metaConfigured && base) {
  const meta = buildMetaAdsVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, {
    metaAds: {
      service: meta.service,
      connections: meta.connections,
      resolvePrincipal: base.resolvePrincipal,
    },
  });
  logger.info("Meta Ads vertical enabled (OAuth provider + tools + connection endpoints)");
} else {
  logger.warn(
    "LIVE META ADS CREDENTIALS NOT CONFIGURED — Meta Ads vertical NOT enabled. Set DATABASE_URL, MASTER_ENCRYPTION_KEY, META_APP_ID, META_APP_SECRET to enable.",
  );
}

if (githubConfigured && base) {
  const gh = buildGitHubVertical({ registry: base.registry, providers: base.providers });
  githubVertical = gh;
  Object.assign(appDeps, {
    github: {
      service: gh.service,
      connections: gh.connections,
      resolvePrincipal: base.resolvePrincipal,
    },
  });
  logger.info("GitHub vertical enabled (App installation provider + tools + connection endpoints)");
} else {
  logger.warn(
    "LIVE GITHUB CREDENTIALS NOT CONFIGURED — GitHub vertical NOT enabled. Set DATABASE_URL, MASTER_ENCRYPTION_KEY, GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_SLUG to enable.",
  );
}

if (awsConfigured && base) {
  const aws = buildAwsVertical({ registry: base.registry, providers: base.providers });
  awsVertical = aws;
  Object.assign(appDeps, {
    aws: { service: aws.service, connections: aws.connections, resolvePrincipal: base.resolvePrincipal },
  });
  logger.info("AWS vertical enabled (STS AssumeRole provider + read-only tools + connection endpoints)");
} else {
  logger.warn(
    "LIVE AWS CREDENTIALS NOT CONFIGURED — AWS vertical NOT enabled. Set DATABASE_URL, MASTER_ENCRYPTION_KEY, AWS_PLATFORM_ACCESS_KEY_ID, AWS_PLATFORM_SECRET_ACCESS_KEY to enable.",
  );
}

if (githubVertical && awsVertical && base) {
  buildDeploymentVertical({
    registry: base.registry,
    github: githubVertical.service,
    aws: awsVertical.service,
  });
  logger.info("ECS deployment execution enabled (explicit GitHub binding to one ECS service)");
} else {
  logger.warn(
    "ECS deployment execution NOT enabled. Live GitHub and AWS credentials are both required. No deployment was simulated.",
  );
}

if (browserConfigured && base) {
  const browser = buildBrowserVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, { browser: { service: browser.service } });
  logger.info("Browser vertical enabled (ephemeral Chromium contexts; origins come from server policy)");
} else {
  logger.warn(
    "LIVE BROWSER AUTOMATION CREDENTIALS NOT CONFIGURED — browser vertical NOT enabled. No browser session was started.",
  );
}

if (mediaConfigured && base) {
  const media = buildMediaVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, { media: { service: media.service } });
  logger.info("Media vertical enabled (typed image provider; no image is generated at startup)");
} else {
  logger.warn("LIVE MEDIA PROVIDER CREDENTIALS NOT CONFIGURED");
}

if (federationConfigured && base) {
  const federation = buildFederationVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, { federation: { service: federation.service } });
  logger.info("External MCP federation enabled (management tools only; no server is contacted at startup)");
} else {
  logger.warn("LIVE EXTERNAL MCP SERVER NOT CONFIGURED");
}

if (plannerConfigured && base) {
  const planner = buildPlannerVertical({ registry: base.registry, providers: base.providers, executor: base.executor });
  Object.assign(appDeps, { planner: { service: planner.service } });
  logger.info("Planner enabled (deterministic plans only; no model call and no execution at startup)");
} else {
  logger.warn("LIVE PLANNER MODEL/PROVIDER CREDENTIALS NOT CONFIGURED");
}

if (cloudflareConfigured && base) {
  const cf = buildCloudflareVertical({ registry: base.registry, providers: base.providers });
  Object.assign(appDeps, {
    cloudflare: { service: cf.service, connections: cf.connections, resolvePrincipal: base.resolvePrincipal },
  });
  logger.info("Cloudflare vertical enabled (API token provider + read-only tools + connection endpoints)");
} else {
  logger.warn(
    "LIVE CLOUDFLARE CREDENTIALS NOT CONFIGURED — Cloudflare vertical NOT enabled. Set DATABASE_URL and MASTER_ENCRYPTION_KEY to enable. Tenant API tokens are stored in the vault at connect time.",
  );
}

const productionProvidersConfigured =
  wpConfigured ||
  gaConfigured ||
  seoConfigured ||
  metaConfigured ||
  githubConfigured ||
  awsConfigured ||
  cloudflareConfigured ||
  browserConfigured ||
  mediaConfigured ||
  federationConfigured ||
  plannerConfigured;
if (!productionProvidersConfigured) {
  logger.warn("LIVE PRODUCTION PROVIDER CREDENTIALS NOT CONFIGURED");
}

const environment = resolveRuntimeEnvironment(process.env);
assertGatewayMayListen(environment, config.auth.enabled);

const databaseUrl = process.env.DATABASE_URL?.trim();
const ownerUrl = process.env.MIGRATION_DATABASE_URL?.trim();
const appDatabase = databaseUrl
  ? new Database(databaseUrl, { connectionTimeoutMillis: 2_000 })
  : undefined;
const ownerDatabase = ownerUrl
  ? new Database(ownerUrl, { connectionTimeoutMillis: 2_000 })
  : undefined;
if (ownerDatabase) {
  Object.assign(appDeps, {
    resolvePrincipal: createAuthSubjectResolver(new AuthIdentityStore(ownerDatabase)),
  });
} else if (!appDeps.resolvePrincipal && appDatabase) {
  Object.assign(appDeps, {
    resolvePrincipal: createDbPrincipalResolver(new MembershipRepository(appDatabase)),
  });
}
const app = createApp({
  ...appDeps,
  readiness: createReadinessProbe({
    authEnabled: config.auth.enabled,
    ...(process.env.MASTER_ENCRYPTION_KEY ? { encryptionKey: process.env.MASTER_ENCRYPTION_KEY } : {}),
    ...(appDatabase ? { database: appDatabase } : {}),
  }),
});

const server = app.listen(config.port, () => {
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

attachProcessShutdown(server, process, (code) => {
  void Promise.all([appDatabase?.close(), ownerDatabase?.close()]).finally(() => process.exit(code));
});
