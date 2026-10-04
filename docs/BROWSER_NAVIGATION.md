# Browser navigation

`browser.navigate` accepts a session id and a URL. `waitUntil` is `load`, `domcontentloaded`, or `networkidle`. Callers cannot set the timeout.

Before navigation the server parses the URL, rejects unsafe schemes and embedded credentials, blocks private and metadata targets, resolves DNS, and checks the origin against the session profile. HTTP is rejected unless the server profile explicitly allows it.

The same checks run again for every redirect hop, popup, iframe, and download URL. A hop to `127.0.0.1` or to a host outside the profile is not trusted because the first URL was allowed. Redirect loops stop at the redirect budget.

Playwright intercepts network requests in the context and applies the same guard before the request continues. That covers the connection target the browser is about to open, not only the URL string the caller typed.

After navigation the server records the final URL and status. A destination that does not load, or that no longer matches policy, is `BROWSER_VERIFICATION_FAILED`.
