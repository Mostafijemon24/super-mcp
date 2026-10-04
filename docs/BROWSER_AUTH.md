# Browser authorization

There is no `browser.admin` permission.

| Role | Browser permissions |
| --- | --- |
| VIEWER | `browser.session.read`, `browser.observe` |
| OPERATOR, DEVELOPER | create, read, close, navigate, observe, screenshot |
| MANAGER | those, plus interact, download, and upload |
| OWNER, ADMIN | every permission |

Interact, download, and upload are not granted to operator, developer, or viewer.

Upload always requires approval. A non-GET form submission, a `data-risk="high"` control, and a site-policy `HIGH_IMPACT` target also require approval. The approval is bound to the session, page, action, current origin, and target. Approval to click one control does not authorize a different control.

Read-only navigation and observation do not require approval. Staging and production use the same tool risk. The gateway approval flag is what the executor checks for high-risk tools.

Audit records contain the organization, actor, session, page, action, sanitized URL, policy result, and failure code. They do not contain passwords, cookies, storage state, or screenshot bytes. Query parameters whose names look like tokens or secrets are redacted before they are stored.
