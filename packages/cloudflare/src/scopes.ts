export const CLOUDFLARE_PROVIDER_ID = "cloudflare";
export const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";

export const CF_SCOPES = {
  CONNECTION_READ: "cloudflare.connection.read",
  ACCOUNTS_READ: "cloudflare.accounts.read",
  ZONES_READ: "cloudflare.zones.read",
  DNS_READ: "cloudflare.dns.read",
  WORKERS_READ: "cloudflare.workers.read",
  R2_READ: "cloudflare.r2.read",
  SSL_READ: "cloudflare.ssl.read",
  HEALTH_READ: "cloudflare.health.read",
} as const;

export type CloudflareScope = (typeof CF_SCOPES)[keyof typeof CF_SCOPES];
