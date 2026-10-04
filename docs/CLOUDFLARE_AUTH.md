# Cloudflare authentication

## Verified assumptions (October 2026)

Cloudflare documents account-owned API tokens (`cfat_` prefix) for durable
integrations, with permission groups scoped to an account or a zone. REST calls use
`Authorization: Bearer`. Rate-limit headers are `Ratelimit` (`r` remaining, `t`
reset), `Ratelimit-Policy`, and `retry-after` on HTTP 429. The published client
limit is 1,200 requests / 5 minutes per token and 200 requests / second per IP.
Super MCP does not hard-code those numbers into allow/deny logic; it honors 429.

`GET /user/tokens/verify` reports token status. It does not echo the token or the
full permission set, so connect probes the read APIs and records which ones succeed.

## ADR — API token strategy

1. `POST /connections/cloudflare/begin` returns the dashboard token URL plus `state`.
2. The token is submitted with `POST /connections/cloudflare/complete` in the JSON
   body. `GET /connections/cloudflare/callback` rejects the request so the token is
   never taken from the query string.
3. The provider verifies the token, lists accounts and zones, and probes Workers,
   R2, DNS, and SSL. `403`/`404` on a probe omits that scope. `401` fails the
   connection.
4. The vault stores the bearer token plus the discovered accounts and zones.
   `connection.account` stores account ids, zone ids, and names — not the token.
5. `expiresAt` is 0. Cloudflare expiry is enforced by Cloudflare; a revoked token
   fails verify with `CONNECTION_REVOKED`. This phase does not create or rotate
   tokens.
6. The gateway mounts the vertical when `DATABASE_URL` and `MASTER_ENCRYPTION_KEY`
   are set, because there is no platform-wide Cloudflare token. Without those, it
   logs `LIVE CLOUDFLARE CREDENTIALS NOT CONFIGURED`. Without a tenant connection,
   tools return `CONNECTION_REQUIRED` and do not invent zones.
