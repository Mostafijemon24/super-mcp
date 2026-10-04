# Browser verification

A Playwright call that does not throw is not treated as success.

Navigation is verified when the final response loaded, the status is below 400, and every hop is still allowed. A click is verified when the URL changes, the control changes, a permitted download is stored, or a permitted popup opens. A click that changes nothing is `BROWSER_VERIFICATION_FAILED`.

A form that lands on a page reporting a validation error is not reported as a successful submission. CAPTCHA and one-time-code challenges stop with `BROWSER_HUMAN_ACTION_REQUIRED`. The provider does not solve them.

`browser.verify` re-checks the current URL against policy. It does not invent a completed business action.

Screenshots are stored as tenant-scoped artifacts with a size cap and an expiry. They are not audit records. Closing the session deletes them. This phase does not visually redact secrets inside a screenshot.
