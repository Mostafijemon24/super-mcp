# WordPress API versus browser

Phase 17 adds a WordPress admin path on top of the Phase 8 connector and the Phase 16 browser. The browser does not replace the connector.

```
requested operation
        │
        ▼
WordPress capability resolver
        │
        ├─ connector advertises the capability and the connection holds the scope
        │     → executionMode API
        │
        ├─ connector advertises the capability but the scope is missing
        │     → SCOPE_REQUIRED
        │     → the browser is not opened
        │
        ├─ connector does not advertise the capability and this operation allows fallback
        │     → executionMode BROWSER
        │
        └─ neither path is allowed
              → CAPABILITY_NOT_SUPPORTED
```

An API call that fails stays on the API. The resolver does not treat `REMOTE_ERROR`, `PROVIDER_UNAVAILABLE`, or `SCOPE_REQUIRED` as a signal to open WordPress Admin.

Every result includes `executionMode` (`API` or `BROWSER`) and a `provenance` object:

- `requested` — the tool id
- `execution` — the mode that ran
- `provider` — `wordpress` or `browser`
- `verification` — `WORDPRESS_API` or `BROWSER`

Phase 8 connector capabilities used for routing are `site.info` and `health.check`. Plugin and theme updates have no connector capability, so they are browser fallbacks. They still cannot run when browser fallback is disabled, the origin policy rejects the site, or the caller lacks `wordpress.browser.plugin.update` / `wordpress.browser.theme.update`.
