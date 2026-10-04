# Operations

Package: `@super-mcp/operations`. Migration: `0010_control_plane.sql`.

Operator permission: `operations.recover`. Read: `operations.read`. Submit: `operations.execute`. Viewers receive read only. Managers receive recover. There is no `operations.admin`.

Useful calls:

- `submit` → `QUEUED`
- `tick` / `claim` + `execute`
- `status`
- `recover(actor, id, action, reason)`
- `verifyAudit`
- `purge`
- `snapshot` / `restore`
- `health`

Tenant database statements set `statement_timeout` and `idle_in_transaction_session_timeout` to 30 seconds inside `withTenant`.

Usage events store organization, execution, capability, provider, units, estimated cost, actual cost, and time. They are the billing foundation. They are not invoices. Unknown actual cost stays null.

## Credential compromise

Revoke the connection and the key id. New executions fail revalidation. Audit `secret_access` shows actor, connection, and purpose, not the secret. Do not print the secret while rotating `CredentialVault`.

## Compliance evidence

Audit rows, config validation failures, worker health, alert rows, and backup restore tests are evidence that controls exist. They are not a certification.

Runbooks live in `docs/runbooks/`.
