# MCP planner integration

The planner does not import the MCP SDK. It reads capability annotations:

- `source: EXTERNAL_MCP`
- `schemaHash`
- `protocolEra` (`MODERN` or `LEGACY`)
- `trust`
- `federationServerId`

`protocolEra` is metadata. It does not raise trust and it does not authorize the tool.

Native and external tools keep different ids. `example.action` is not replaced by `external.<server>.example.action`.

When both can serve the same purpose, the native capability is selected. If the native capability is unauthorized, the external one is not a substitute. The plan fails with `FORBIDDEN`.

If the native capability is unavailable, the external one is selected only when `allowEquivalentFallback` is true. A higher-risk or higher-cost fallback stays `APPROVAL_REQUIRED`. A changed `schemaHash` makes an existing plan `PLAN_STALE` before `ToolExecutor` runs.
