# Browser limitations

- Sessions and artifacts are in memory for one gateway process. A restart drops them. Row-level security is not used because there is no browser session table.
- DNS is resolved and checked before a request continues. Chromium is not pinned to that exact address afterward, so a rebinding window remains. Every request, redirect, popup, and iframe is checked again.
- The provider does not classify every website action. Approval covers uploads, non-GET form methods, `data-risk="high"`, and an optional site-policy hook.
- Screenshots can contain visible secrets. They are access-controlled artifacts, not redacted images.
- Download MIME for the live browser is inferred from the filename extension. An unknown type is blocked. A safe extension with a dangerous payload is not executed, and it is not deeply inspected.
- There is no persistent login profile, cookie export, or storage-state export.
- There is no CAPTCHA, MFA, or bot-detection bypass.
- There is no autonomous observe-think-act loop and no model inside the browser package.
- The gateway starts the browser vertical only when `BROWSER_ALLOWED_ORIGINS` is set. Otherwise it logs `LIVE BROWSER AUTOMATION CREDENTIALS NOT CONFIGURED` and does not open a session.
