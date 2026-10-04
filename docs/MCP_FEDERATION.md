# External MCP federation

Super MCP connects to an external MCP server only after an administrator registers a configuration-owned endpoint. The permanent identity is `federationServerId` (`smcp_mcp_...`), not the hostname or display name.

Registration records:

- organization
- display name
- Streamable HTTP endpoint
- trust `UNTRUSTED`
- enabled `false`

`mcp.federation.server.refresh` calls protocol discovery and `tools/list`. Each tool is stored as external metadata with a SHA-256 schema hash. Safe read tools that Super MCP independently classifies as `LOW` may be enabled. Everything else stays disabled until review.

Executable tools are published in `ToolRegistry` under `external.<server hash>.<name>`. Their `providerId` is `mcp-federation` and their source is `EXTERNAL_MCP`. Native tools keep their own ids.

The management tools are:

- `mcp.federation.server.register`
- `mcp.federation.server.remove`
- `mcp.federation.server.enable`
- `mcp.federation.server.disable`
- `mcp.federation.server.disconnect`
- `mcp.federation.connection.test`
- `mcp.federation.server.health`
- `mcp.federation.server.refresh`
- `mcp.federation.servers.list`
- `mcp.federation.server.inspect`
- `mcp.federation.tools.list`
- `mcp.federation.tool.inspect`
- `mcp.federation.tool.review`
- `mcp.federation.tool.enable`
- `mcp.federation.tool.disable`
- `mcp.federation.trust.set`
- `mcp.federation.task.get`

There is no generic call tool. A discovered tool runs only through its own registry handler.

Permissions:

- `mcp.federation.read`
- `mcp.federation.connect`
- `mcp.federation.manage`
- `mcp.federation.review`
- `mcp.federation.execute`

Viewers can read. Managers can manage, review, connect, and execute. There is no `mcp.admin` permission.

Durable rows live in `mcp_federation_servers`, `mcp_federation_tools`, and `mcp_federation_tasks`. Secrets stay in `CredentialVault`.
