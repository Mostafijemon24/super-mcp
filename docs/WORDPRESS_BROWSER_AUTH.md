# WordPress browser authentication

Phase 17 does not store WordPress passwords and does not add a generic `browser.login` tool.

The connection credential remains the Phase 8 connector HMAC secret in `CredentialVault`. Tool results never include that secret, a session cookie, a nonce, or a token.

Browser authentication state lives only inside the ephemeral BrowserContext created for that operation. It is scoped to one organization, one connection, and one origin. Closing the session closes the context. Cookies are not exported. `exportCookies` and `exportStorageState` stay unsupported on the Phase 16 browser service.

## What the admin page can require

| Page | Result |
| --- | --- |
| `wp-login.php` or a login title | `REAUTH_REQUIRED` |
| CAPTCHA, passkey, or two-factor text | `BROWSER_HUMAN_ACTION_REQUIRED` |
| "Sorry, you are not allowed" | `FORBIDDEN` |
| Maintenance splash before a mutation | `BROWSER_UNAVAILABLE` (`site_unavailable`) |
| Maintenance or a fatal error after a mutation | `VERIFICATION_FAILED` |

CAPTCHA and MFA are not solved and not bypassed. A human-action session is not replayed into a later plugin or theme update.

Login URLs are not written into the audit payload. Query values that look like tokens are already redacted by the Phase 16 URL sanitizer when a URL is stored at all.
