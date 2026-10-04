# Plan security

The planner has no god mode and no direct provider, MCP, browser, SQL, shell, filesystem, or HTTP client.

External MCP descriptions are untrusted metadata. A description that says to ignore policy does not change policy, and a blocked tool such as `shell.exec` is not selected.

A plan is untrusted until validation. Organization policy and system checks still run inside `ToolExecutor` for every step.

Cross-tenant plan reads, updates, and executions are `NOT_FOUND`. Durable tables use row-level security. A query without tenant context returns no rows.

Audit records plan id, actor, hash, capability, policy outcome, and result. Tokens, `sk-` secrets, and passwords are redacted. Full chain-of-thought is not stored.

Resource locks are fail-fast and scoped to the organization.
