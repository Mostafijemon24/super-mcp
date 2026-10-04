# Cloudflare policy

Phase 13 tools are `READ`. DNS write is intentionally absent until a later phase
puts it through `PolicyEngine` and approval binding.

Permissions (no `cloudflare.admin`):

```text
cloudflare.connection.read
cloudflare.accounts.read
cloudflare.zones.read
cloudflare.dns.read
cloudflare.workers.read
cloudflare.r2.read
cloudflare.ssl.read
cloudflare.health.read
cloudflare.connect
```

Reads are on every role including VIEWER. `cloudflare.connect` matches AWS:
OWNER, ADMIN, MANAGER, and DEVELOPER.

Both layers must pass. The executor checks the Super MCP permission and the
connection scope (`cloudflare.dns.read` and so on). Cloudflare's own token
permission is the third fact: a `403` becomes `SCOPE_REQUIRED`. A scope that was
not probed successfully at connect time is already `SCOPE_REQUIRED` before HTTP.

Future DNS and certificate changes are category `dns` / `network` in
`futureMutationPolicy` (HIGH, approval required). They are not implemented.
