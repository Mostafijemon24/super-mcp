# Browser sessions

`browser.session.create` opens a session for a server-owned profile. It does not navigate. The response contains the session id, expiry, origin summary, and capabilities. It does not contain a process id, a filesystem path, cookies, or storage state.

Each session has its own BrowserContext:

```text
browser process
  → isolated context
    → pages
```

Sessions expire on a maximum lifetime and an idle timeout. They also stop at an action budget and a page budget. Callers cannot set those limits to zero.

`browser.session.close` stops the context, deletes temporary screenshots and downloads, and marks the session closed. A second browser process is not started for every action. Contexts share one Chromium process until shutdown or a crash.

If the browser process exits, open sessions become `FAILED`. The old context is not restored. A new session starts empty.

Two actions cannot mutate one session at the same time. The second call returns `CONFLICT`.

Session records live in process memory. They store metadata, not cookies or tokens. There is no Phase 16 database migration.
