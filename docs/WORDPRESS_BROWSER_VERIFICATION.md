# WordPress operation verification

Browser navigation or a successful click is not success.

Order:

1. API execution, then an API read (`site.info` or `health.check`).
2. Browser execution, then `health.check` when the connector advertises it and the connection holds `wp.health.read`.
3. Browser execution, then a second read of the admin observation, only when the health API cannot be used.

For a plugin or theme update the second read must show:

- the same slug still present
- a version different from the version recorded before the click
- that version equal to the approved target version when one was supplied
- the same activation state as before the click

If the version did not change, the state is `VERIFICATION_FAILED`. The service does not click Update again and does not roll the plugin or theme back.

If the page is WordPress maintenance mode or a fatal error after the click, the state is also `VERIFICATION_FAILED`. Maintenance files are not edited. The theme and plugin file editors are not opened.

`wordpress.browser.operation.verify` repeats this check without the mutation. A failed verification is not automatically repaired.

Health-check failures after an otherwise successful version change are `VERIFICATION_FAILED` with reason `api_health`. The update is not retried.
