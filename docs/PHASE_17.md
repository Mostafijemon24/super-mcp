# Phase 17 — Verified WordPress browser operations

Status: implemented.

Baseline: Phase 16 commit `0e2dbba`, 498 tests.

Phase 17 routes each WordPress admin operation through a capability resolver:

- advertised connector capability + required scope → Phase 8 API
- missing scope on an advertised capability → `SCOPE_REQUIRED` (no browser)
- capability not advertised, and the operation is on the fallback list → Phase 16 browser, bound to the connection origin
- anything else → `CAPABILITY_NOT_SUPPORTED`

The browser path reuses `@super-mcp/browser`. It does not start a second Playwright runtime, does not accept an admin URL from the caller, and does not export cookies. Plugin and theme updates are single-target, approval-bound, locked per site, idempotent when completed, and verified by the health API when that API is usable.

See `WORDPRESS_API_VS_BROWSER.md`, `WORDPRESS_BROWSER.md`, `WORDPRESS_BROWSER_AUTH.md`, `WORDPRESS_BROWSER_POLICY.md`, `WORDPRESS_BROWSER_OPERATIONS.md`, `WORDPRESS_BROWSER_VERIFICATION.md`, `WORDPRESS_BROWSER_SECURITY.md`, and `WORDPRESS_BROWSER_LIMITATIONS.md`.
