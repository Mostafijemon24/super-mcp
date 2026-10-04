# Federation limitations

- The installed SDK is 1.32.0. Protocol negotiation is `2025-11-25`. `2026-07-28` and a separate SDK v2 package are not available here, so they are not claimed.
- stdio and local MCP processes are disabled. There is no sandbox for an arbitrary command.
- The gateway does not dial an external server at startup. Without `MCP_FEDERATION_SERVER_URL` and `DATABASE_URL` it logs `LIVE EXTERNAL MCP SERVER NOT CONFIGURED`.
- There is no official-registry install, no package download, and no automatic tool chain.
- Mutation verification is `UNAVAILABLE`. No generic rollback exists.
- OAuth issuer and scope checks are enforced. Interactive authorization-code login for a newly registered server is not a second OAuth implementation in this phase.
- Full MCP task streaming and task enumeration are not exposed.
- External browser, media, WordPress, filesystem, SQL, and network tools are blocked rather than bridged into those native providers.
- Phase 20 is not implemented. This phase only leaves source, trust, risk, permission, approval, schema, and tenant metadata on the tool result.
