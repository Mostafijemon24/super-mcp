# Browser

Phase 16 adds a controlled browser execution substrate. An AI host sends a typed action. Super MCP decides whether that action is allowed, runs it in an ephemeral Chromium context, checks the result, and writes an audit record.

The browser is not an autonomous agent. It does not plan, loop, or interpret page text as instructions.

```text
AI host
  → MCP gateway
  → tool registry and tool executor
  → authorization and approval
  → browser session
  → origin and SSRF guard
  → typed action
  → Playwright Chromium
  → observation and verification
  → audit
```

Playwright is pinned at `1.63.0`. The server launches Chromium with a fixed argument list. Callers cannot pass flags, a proxy, an executable path, or a Chrome profile.

Each session gets its own non-persistent `BrowserContext`. Cookies, storage, and downloads stay inside that context and are dropped when the session closes.
