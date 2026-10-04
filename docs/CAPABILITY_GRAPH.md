# Capability graph

`CapabilityGraph` is rebuilt from `ToolRegistry` and `ProviderRegistry` on every plan and execution. There is no second hand-written tool list.

Each node keeps the registry's permissions, risk, approval flag, version, and status. Optional annotations may add purpose, cost, trust, schema hash, and federation server id. Annotations cannot grant permissions.

Sources are `NATIVE`, `EXTERNAL_MCP`, `BROWSER`, `MEDIA`, `DEPLOYMENT`, and `OTHER`. External tools keep `EXTERNAL_MCP`, trust, and schema hash. They are not presented as native.

Ranking prefers a native capability over an external MCP capability with the same purpose. A browser capability is used only when the native capability is not registered and `allowBrowserFallback` is set. If the actor is not allowed to use the native capability, the planner does not switch to the browser.

Blocked, stale, disabled, unauthorized, and unavailable nodes are not selectable. `planner.*` tools are excluded so a plan cannot call the planner.
