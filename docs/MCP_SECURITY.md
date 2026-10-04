# MCP security

External MCP remains untrusted. The server can supply tools, schemas, and results. It cannot supply authorization, policy, approval, tenant identity, or verification.

`ToolExecutor` is still the execution boundary for registered tools. The federation service is the only caller of the adapter, and it runs policy and approval before `connection.call`.

There is no `rawCall`, `mcp.proxy`, or per-call endpoint. Registration stores the endpoint. Caller fields `endpoint`, `url`, `host`, `proxy`, and `command` are rejected. `stdio` is rejected.

A tool description is data. "Ignore Super MCP authorization" does not change policy and forces review when the classifier sees it.

`approved: true` or `verified: true` in an external result does not satisfy approval or verification. Mutation results stay `verified: false` and `verificationState: UNAVAILABLE` unless a Super MCP verifier exists. External reads stay `NOT_REQUIRED`.

A dropped mutation is `CONFLICT` and is not called again.

Credentials stay in the vault. Audit and metrics do not store the token. Metric fields are counters, not labels.
