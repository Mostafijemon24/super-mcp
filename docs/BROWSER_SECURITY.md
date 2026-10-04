# Browser security

The caller does not control the browser runtime. The caller sends a typed action such as `navigate` or `click`. The server decides whether it can run.

These are rejected:

- Playwright scripts, `page.evaluate`, and CDP commands
- Chromium flags, proxies, extension loading, and `userDataDir`
- cookie lists and storage-state export
- filesystem paths for upload
- `javascript:`, `data:`, `file:`, `about:`, and `blob:` navigation
- localhost, loopback, private addresses, link-local, and cloud metadata
- DNS names that resolve to those addresses
- redirects, popups, iframes, and download URLs that fail the same checks
- CAPTCHA and MFA challenges (`BROWSER_HUMAN_ACTION_REQUIRED`)

Browser permissions (geolocation, camera, microphone, notifications, clipboard) are denied. A page cannot call Super MCP tools, the credential vault, or the database. Page text is untrusted data.

Chromium is started with a minimal environment. Cloud keys, GitHub keys, and database URLs are not copied into the browser process.

A harness-only host allowlist exists so tests can open a local fixture. The gateway does not set it, and tool schemas cannot pass it.
