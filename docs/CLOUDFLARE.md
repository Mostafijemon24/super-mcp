# Cloudflare provider

`@super-mcp/cloudflare` is a read-only inventory provider. The API origin is fixed
to `https://api.cloudflare.com/client/v4`. Requests send `Authorization: Bearer`.
The global API key (`X-Auth-Key` / `X-Auth-Email`) is not implemented.

Tools:

| Tool | Notes |
| --- | --- |
| `cloudflare.connection.test` | `GET /user/tokens/verify`. Token is not returned. |
| `cloudflare.accounts.list` | Accounts stored on the connection. |
| `cloudflare.zones.list` / `cloudflare.zone.get` | Inventory. Duplicate names → `REQUIRES_INPUT`. |
| `cloudflare.dns.records.list` | Read-only. |
| `cloudflare.workers.list` / `cloudflare.worker.get` | Script metadata from the list API. Source is not downloaded. |
| `cloudflare.r2.buckets.list` / `cloudflare.r2.bucket.get` | Bucket metadata. No object APIs. |
| `cloudflare.ssl.status` | Zone SSL mode and certificate-pack statuses. No TLS writes. |
| `cloudflare.health.summary` | Token verify plus account and zone counts from the connection inventory. |

See [`CLOUDFLARE_AUTH.md`](./CLOUDFLARE_AUTH.md) and
[`CLOUDFLARE_RESOURCES.md`](./CLOUDFLARE_RESOURCES.md).
