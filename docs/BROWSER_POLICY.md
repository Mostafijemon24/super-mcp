# Browser policy

Policy is registered by the server. Tool input cannot submit a policy document.

A profile contains:

- allowed origins
- allowed actions
- lifetime, idle, page, action, redirect, download, and upload limits
- whether downloads, uploads, popups, or HTTP are enabled
- which actions require approval

The gateway reads `BROWSER_ALLOWED_ORIGINS`. Without that variable the browser vertical stays off. Optional server flags are `BROWSER_ALLOW_HTTP`, `BROWSER_ALLOW_DOWNLOADS`, `BROWSER_ALLOW_UPLOADS`, and `BROWSER_ALLOW_POPUPS`. They default to off.

Origins are parsed as scheme, hostname, and port. `example.com` does not allow `evil.example.com` or `example.com.attacker.example`. A wildcard such as `https://*.example.com` matches one hostname label. `*.com` and public-suffix wildcards are rejected.

`requireApprovalFor` defaults to form submission and upload. A site-policy hook can mark a specific target `HIGH_IMPACT`. An element with `data-risk="high"` also requires approval. The approval object must match the session, page, action, origin, and target. A mismatch is `CONFLICT`.

Phase 16 does not ship a catalog of site policies. The hook is the extension point.
