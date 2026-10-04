# Federation protocol

The federation client is `@modelcontextprotocol/client` 2.3.0. See `docs/MCP_PROTOCOL_COMPATIBILITY.md` for the negotiated versions.

The client offers `2026-07-28` first. Legacy `initialize` sessions are recorded as `LEGACY` when policy still allows them. They are not stored as `2026-07-28`.

stdio and remote process execution stay disabled. Streamable HTTP uses `redirectPolicy: "same-origin"` and `reconnectionOptions.maxRetries: 0`. `guardedFetch` checks every request and one same-host redirect, caps `content-length`, and does not disable TLS verification.

Health and connection tests use discovery. They do not call create, delete, or any other business tool.

Sessions are cached by `organizationId:federationServerId`. A refresh closes the session first. Session ids are not returned to the model.

The gateway's own MCP server is a separate package, `@modelcontextprotocol/sdk` 1.32.0. That pin is the inbound control-plane server, not the federation client.
