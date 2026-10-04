# WordPress browser security

Phase 17 keeps the Phase 8 and Phase 16 boundaries.

- The caller cannot choose an admin URL. The origin comes from the paired connection.
- The session allowlist is that origin intersected with the global browser allowlist. It is never wider.
- Redirects are checked hop by hop. Another site is `BROWSER_ORIGIN_BLOCKED`. A private or metadata address is `BROWSER_SSRF_BLOCKED`.
- A missing connector scope is `SCOPE_REQUIRED`. The browser is not used to perform the scoped API operation anyway.
- High updates require a bound approval. A stale version, a different slug, a different connection, or `executionMode: API` on a browser grant is `CONFLICT`.
- One mutation at a time per organization and connection.
- Identical completed updates are not executed again.
- Sessions are ephemeral and site-specific. Cross-tenant ids are `NOT_FOUND`.
- Audit records contain ids, the mode, the slug, versions, the policy decision, and the verification state. They do not contain passwords, cookies, nonces, tokens, or page bodies.
- Screenshots are not attached to WordPress audit events.
- No Playwright trace is stored.
- CAPTCHA, MFA, and passkey pages stop with `BROWSER_HUMAN_ACTION_REQUIRED`.

The following stay impossible through this provider: arbitrary Playwright, arbitrary selectors, arbitrary PHP, the file editor, database administration, plugin or theme installation, plugin or theme deletion, user administration, cookie export, and storage-state export.

WordPress nonces are not extracted or stored. The update click uses the admin page so WordPress can attach its own nonce. That click is still verified by a later read.
