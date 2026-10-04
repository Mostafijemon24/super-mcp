# Browser uploads

Uploads are off unless the server profile allows them. `browser.upload.execute` is high risk and requires approval.

The tool accepts a managed artifact id. A `path` or `filePath` field is rejected with `BROWSER_UPLOAD_BLOCKED` and is not opened. The server resolves the artifact from the tenant's artifact store, checks the type and size, and passes the bytes to the page. The browser does not receive a server filesystem path.

An artifact from another organization is `NOT_FOUND`. The approval must name the same session, page, origin, and artifact id.

There is no general document library in this phase. Platform code can register a managed file on a session. Callers cannot point the browser at `/etc/passwd`, home-directory keys, or environment files.

After the file input is set, the action is verified by observing that the control changed. A Playwright call that returns without an observed change is `BROWSER_VERIFICATION_FAILED`.
