# Browser downloads

Downloads are off unless the server profile sets `allowDownloads`. The context is created with Playwright download acceptance only in that case.

A download still has to pass:

- the session download permission and budget
- a size limit
- an allowlisted type: text, csv, json, pdf, png, or jpeg
- a blocked extension check for executables, scripts, installers, and HTML
- a filename reduced to a single safe path segment
- the same origin and SSRF checks when the download URL is known

`../../etc/passwd` is stored as `passwd` inside the artifact store, not as a filesystem path. The bytes are not executed. `browser.download.get` reads them for the owning organization. Another tenant receives `NOT_FOUND`.

Context close deletes temporary download files. Playwright removes context-owned download files when the context closes.
