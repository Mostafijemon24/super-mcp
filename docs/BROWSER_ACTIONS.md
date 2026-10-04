# Browser actions

Tools are registered on the shared tool registry and run through the tool executor.

| Tool | Permission | Risk |
| --- | --- | --- |
| `browser.session.create` | `browser.session.create` | LOW |
| `browser.session.get` | `browser.session.read` | READ |
| `browser.session.close` | `browser.session.close` | LOW |
| `browser.page.list`, `browser.page.get`, `browser.element.inspect`, `browser.verify` | `browser.observe` | READ |
| `browser.navigate`, `browser.back`, `browser.forward`, `browser.reload` | `browser.navigate` | LOW |
| `browser.click`, `browser.fill`, `browser.select`, `browser.check`, `browser.uncheck`, `browser.press` | `browser.interact` | MEDIUM |
| `browser.screenshot` | `browser.screenshot` | LOW |
| `browser.download.get` | `browser.download` | MEDIUM |
| `browser.upload.execute` | `browser.upload` | HIGH, approval required |

There is no `browser.login`, `browser.evaluate`, `browser.cookies.list`, or `browser.admin` tool.

Elements are addressed by role, accessible name, label, text, test id, or a bounded CSS selector. Selectors that contain `javascript:` or CSS expressions are rejected.

`browser.page.get` returns a bounded title and text excerpt. It does not return the whole DOM. Password fields are marked sensitive and their values are omitted.

Sensitive fill uses a credential id. The vault reveal stays inside the action. The secret is not written to the tool result or the audit log. There is no generic login flow.
