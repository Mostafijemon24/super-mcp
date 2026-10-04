# Super MCP go-live steps

These commands match the Hostinger VPS that is already running Super MCP in Docker.
n8n is the Docker Compose project in `/opt/n8n`, not a pm2 process. Apache is cPanel,
so `a2ensite` is not the command that changes `n8n.avonixai.com`.

Do not stop n8n until the local authenticated MCP request succeeds and the Apache
reload has been checked.

## 1. Publish the new commit and migrate

On the workstation, commit and push. On the VPS, `/opt/super-mcp` must be a git
checkout of that remote. Then:

```bash
bash /opt/super-mcp/deploy/deploy-to-vps.sh
```

The script pulls, builds `super-mcp:<commit>`, and runs the migrate service.
That service reads `MIGRATION_DATABASE_URL` from `/opt/super-mcp/.env.production`.
`0013_auth_identity.sql` adds `users.auth_provider` and `users.auth_subject`.
It does not use the n8n database.

## 2. Restart the gateway on the existing private port

The same script starts the gateway and both workers, then calls:

```bash
curl -fsS http://127.0.0.1:8787/health
curl -fsS http://127.0.0.1:8787/ready
```

The gateway stays on `127.0.0.1:8787`. Do not publish PostgreSQL or the workers.

## 3. Prove one authenticated MCP request

Send a real Auth0 access token only in the VPS shell. Do not print the token.
The token `sub` may be `auth0|...`. The gateway stores that exact value in
`users.auth_subject`, creates "Default Organization" on first login, and assigns
OWNER. A second request for the same subject reuses that membership. A token
`role` claim does not change the database role.

```bash
curl -sS -D - -o /tmp/mcp-auth-body.txt \
  -H "Authorization: Bearer $TEST_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -X POST http://127.0.0.1:8787/mcp \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"bootstrap","version":"0"}}}'
```

Continue only when the body is an MCP initialize result and the new user,
organization, and ACTIVE OWNER membership exist. Then unset `TEST_ACCESS_TOKEN`.

## 4. Point the existing HTTPS vhost at the gateway

Find the live proxy. On this cPanel host it is not `sites-enabled`:

```bash
apachectl -S | awk '/n8n.avonixai.com/'
```

The included proxy file is:

```text
/etc/apache2/conf.d/userdata/ssl/2_4/n8navonixai/n8n.avonixai.com/postmill-proxy.conf
```

```bash
bash /opt/super-mcp/deploy/deploy-to-vps.sh --switch-traffic
```

That copies the file to `/root/n8n-backup/postmill-proxy.conf.pre-super-mcp`,
replaces `127.0.0.1:5678` with `127.0.0.1:8787`, runs `apachectl configtest`,
and then `apachectl graceful`. Certificate lines in the main vhost stay as they are.

`deploy/mcp-gateway.conf` is the same proxy in VirtualHost form for a host that
uses Debian site files. Do not run `a2ensite` on this server.

## 5. Stop n8n only after the public MCP request succeeds

```bash
curl -sS -D - https://n8n.avonixai.com/mcp \
  -H "Authorization: Bearer $TEST_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -X POST \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"bootstrap","version":"0"}}}'
```

Then:

```bash
bash /opt/super-mcp/deploy/deploy-to-vps.sh --stop-n8n
```

Do not delete the n8n volume or `/root/n8n-backup`. To roll back, restore the
copied Apache file, run `apachectl graceful`, and start the n8n Compose project again.
