# Production safety

Production is the explicit value of `SUPER_MCP_ENVIRONMENT`. Staging is a different value. `NODE_ENV` and the hostname do not select it. An unset variable stays `development`, and `assertDeployedEnvironment` rejects that for a deployed process. A production mutation requires an approval id, a target binding other than `latest`, `first`, or `current`, and the same resource environment as the process.

Before the effect, the worker rechecks actor permission, policy denial, approval hash and expiry, plan hash, capability hash, target binding, and connection state. Quota is checked again. High-risk work without approval fails closed.

Feature flags cannot set `disableRls`, `disableAuthorization`, `disablePolicy`, `disableApproval`, or `disableVerification`. Invalid lease, burst, or limit config fails startup. Defaults are finite.

Break-glass is `operations.recover` plus a short reason. The reason is hashed into the audit outcome. Values that look like `sk-`, bearer tokens, or passwords are rejected. Recovery actions are `retry-safe`, `reconcile`, `cancel`, and `resolve`. `resolve` cancels. It does not mark success. There is no superuser bypass and no rollback method on the control plane.

Gateway JSON bodies are capped at 4mb. Header size stays the Node default. MCP routes are not given CSP or HSTS. Non-MCP routes set nosniff, no-referrer, and `X-Frame-Options: DENY`.

The control plane does not spawn a shell, open SSH, run kubectl, run Terraform, or add a generic HTTP proxy.
