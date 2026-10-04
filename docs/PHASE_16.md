# Phase 16

Phase 16 adds the secure browser substrate on top of the Phase 15 deployment baseline (`de2b6b5`).

The package is `@super-mcp/browser`. Playwright `1.63.0` drives Chromium. Tools enter through the existing registry, executor, authorization, and approval path.

Included:

- ephemeral per-session BrowserContexts
- server-owned origin profiles and limits
- SSRF and redirect checks, including DNS resolution
- typed navigation, inspection, click, fill, select, check, screenshot, download, and upload
- vault-backed sensitive fill without returning the secret
- approval for upload and high-risk submission
- tenant-scoped artifacts
- crash, timeout, idle, and concurrency handling

Not included:

- an autonomous browser agent
- CAPTCHA or MFA solving
- cookie or storage export
- a persistent Chrome profile
- a database migration

See `docs/BROWSER.md` and the browser security, session, policy, action, navigation, download, upload, auth, verification, and limitation notes.
