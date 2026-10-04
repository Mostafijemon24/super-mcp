# MCP transport

Production transport is Streamable HTTP from `@modelcontextprotocol/client` 2.3.0.

`redirectPolicy` is `same-origin`. `reconnectionOptions.maxRetries` is 0, so a dropped call is not replayed by the transport. `guardedFetch` checks the registered URL and one redirect with the existing SSRF guard, caps `content-length`, and leaves TLS verification on.

Blocked destinations include localhost, `127.0.0.1`, `::1`, RFC1918, link-local, and the metadata address. A hostname that resolves to a public address and later to a private address is checked again on the next request. A redirect to another host or a private address is blocked.

The gateway does not set `allowTrustedLocal`. Tests that need a public resolver inject one. The modern conformance fixture replaces `fetch` and does not dial the network.

stdio and command registration stay disabled.
