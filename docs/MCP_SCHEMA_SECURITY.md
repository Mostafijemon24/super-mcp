# MCP schema security

Discovered schemas are untrusted. `assertSchemaSafe` still rejects oversized documents, depth above 8, too many properties, large enums, cycles, and `$ref`.

The schema hash is SHA-256 of the canonical input schema and output schema. A change marks the tool `STALE` and disables it. An approval bound to the old hash does not execute.

Output is checked against a discovered output schema when one was stored. A missing required field is `MCP_OUTPUT_INVALID`. The result is not passed to the planner as a successful tool result.

More tools than `maxToolsPerServer` (default 64) is `MCP_SCHEMA_ERROR`. Discovery does not keep a truncated list. Response bodies above the configured byte cap are rejected. Default output cap remains 65,536 bytes.

External annotations cannot set `approved`, `policy`, `organizationId`, `actorId`, or `verified`. The stored annotation records `protocolEra`, `protocolVersion`, and `untrusted: true`.
