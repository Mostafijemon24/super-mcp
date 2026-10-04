# MCP protocol compatibility

Primary offer: `2026-07-28` (`MODERN`).

Legacy versions, accepted only when `allowLegacyProtocol` is not set to false:

- `2025-11-25`
- `2025-06-18`
- `2025-03-26`
- `2024-11-05`
- `2024-10-07`

`auto` probes with `server/discover`. If the server does not offer `2026-07-28`, the SDK falls back to `initialize` and Super MCP records `LEGACY` plus the negotiated version. The audit event is `NEGOTIATED LEGACY <version>`.

`allowLegacyProtocol: false` pins `2026-07-28`. A legacy server fails with `PROTOCOL_VERSION_UNSUPPORTED`. There is no silent downgrade.

A version outside both lists also fails closed.

Modern does not mean trusted. Legacy does not mean blocked. Trust remains `UNTRUSTED` until a reviewed edge is set, and that edge still does not grant authorization.

A protocol change on refresh marks discovered tools stale. Existing approvals are not reused.
