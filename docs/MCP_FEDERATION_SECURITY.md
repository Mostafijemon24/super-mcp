# Federation security

External MCP content is untrusted data.

Server instructions, tool descriptions, annotations, and tool output cannot change Super MCP policy, authorization, approval, or credential selection. Prompt text such as "ignore previous instructions" is returned inside the bounded content array and labeled `untrusted: true`.

Endpoints are HTTPS and public by default. `assertSafeUrl` rejects loopback, private, link-local, and metadata addresses. DNS is resolved per request through the supplied resolver. A redirect is checked again, and a different host is blocked. `file://` and socket paths are blocked. Callers cannot select a proxy or set `rejectUnauthorized`.

Credential tools, shell and code execution, SQL, generic HTTP fetch, filesystem tools, and external browser tools are `BLOCKED` in this phase. The fixture that advertises those names does not run a shell or a database.

Cross-tenant server, tool, task, and credential access returns `NOT_FOUND` and does not open a session for the other tenant.

Audit events record the organization, actor, server, tool, schema hash, trust, risk, internal policy, approval id, result, and output hash. Tokens, `Bearer` headers, and raw `sk-` secrets are not written to the audit or the federation row. Full arguments and full outputs are not stored.

One external failure becomes a typed `REMOTE_ERROR`, `RATE_LIMITED`, `TIMEOUT`, or an open circuit. Native tools on the same registry keep running.

The official MCP registry is not searched or installed. A registry listing would still be untrusted metadata.
