# WordPress browser policy

The Phase 16 browser policy still applies: scheme checks, origin match, SSRF and DNS checks, redirect hops, no arbitrary JavaScript, no caller filesystem path, no cookie export.

Phase 17 narrows it. The session profile's allowlist is the canonical WordPress origin only.

```
effective origin = intersection(global BROWSER_ALLOWED_ORIGINS, connection origin)
```

If `BROWSER_ALLOWED_ORIGINS` is unset, the session allowlist is still only the connection origin. That does not add the origin to the global browser vertical. If the global list is set and the connection origin is not in it, the operation fails with `BROWSER_ORIGIN_BLOCKED` and no session is created.

HTTP site URLs are rejected for browser operations. A redirect to another host, a look-alike host, or a private address fails with `BROWSER_ORIGIN_BLOCKED` or `BROWSER_SSRF_BLOCKED`.

## Permissions

There is no `wordpress.browser.admin` permission.

| Permission | Who |
| --- | --- |
| `wordpress.browser.read` | viewer, operator, developer, manager, owner, admin |
| `wordpress.browser.mutate` | manager, owner, admin |
| `wordpress.browser.plugin.update` | manager, owner, admin |
| `wordpress.browser.theme.update` | manager, owner, admin |

Plugin update requires both mutate and `wordpress.browser.plugin.update`. Theme update requires both mutate and `wordpress.browser.theme.update`. Owner and admin receive these through the full permission set.

Reads are `READ`. The two updates are `HIGH` and `requiresApproval`. The executor blocks a high tool until `approval.approved` is true. The service then checks that the approval is bound to the same connection, operation, slug, origin, execution mode `BROWSER`, current version, and target version.

A browser approval does not authorize an API execution mode, a different plugin, or a different site. If the live version no longer matches the approval snapshot, the result is `CONFLICT` and the update control is not clicked.

## Concurrency and idempotency

A site-level lock is the organization id plus the connection id. A second mutation for that site returns `CONFLICT` while the first is running.

A completed mutation is stored under connection, operation, slug, current version, and target version. The same approved request returns that stored result and does not click again.
