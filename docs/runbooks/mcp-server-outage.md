# MCP server outage

Detection: external MCP executions of kind `mcp` fail or sit in `RETRY_WAIT`. Federation metrics from Phase 21 still count discovery and call failures.

Containment: MCP executions count against the MCP quota. Schema or protocol drift fails as `CAPABILITY_STALE` or the existing federation error. Do not bypass ToolExecutor.

Recovery: same as provider outage. Unknown MCP mutations are not retried. Refresh the server only through the federation service.

Verification: a changed capability hash blocks the queued execution. A native tool that is forbidden is not replaced by an external server.

Post-incident: keep the negotiated protocol and schema hash in the audit fields already stored by federation. Do not store tokens.
