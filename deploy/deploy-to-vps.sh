#!/bin/bash
# Rebuild and restart the private Super MCP stack on this cPanel VPS.
# Public Apache and n8n are not changed unless you pass an explicit flag.
set -euo pipefail

ROOT=/opt/super-mcp
COMPOSE=(docker compose -f "$ROOT/deploy/docker-compose.production.yml" -p super-mcp)
PROXY=/etc/apache2/conf.d/userdata/ssl/2_4/n8navonixai/n8n.avonixai.com/postmill-proxy.conf
BACKUP=/root/n8n-backup/postmill-proxy.conf.pre-super-mcp

cd "$ROOT"

if [[ ! -d .git ]]; then
  echo "BLOCKED: $ROOT is not a git checkout, so git pull cannot run." >&2
  exit 1
fi

git pull --ff-only
SHA="$(git rev-parse HEAD)"
docker build -f "$ROOT/apps/mcp-gateway/Dockerfile" -t "super-mcp:${SHA}" "$ROOT"

python3 - "$SHA" << 'PY'
import sys
from pathlib import Path
sha = sys.argv[1]
path = Path("/opt/super-mcp/deploy/.env")
lines = path.read_text().splitlines()
out = []
seen = False
for line in lines:
    if line.startswith("SUPER_MCP_IMAGE_TAG="):
        out.append(f"SUPER_MCP_IMAGE_TAG={sha}")
        seen = True
    else:
        out.append(line)
if not seen:
    raise SystemExit("SUPER_MCP_IMAGE_TAG is missing from deploy/.env")
path.write_text("\n".join(out) + "\n")
path.chmod(0o600)
PY

# MIGRATION_DATABASE_URL is read from /opt/super-mcp/.env.production by the migrate service.
"${COMPOSE[@]}" up -d --no-deps postgres
"${COMPOSE[@]}" run --rm migrate
"${COMPOSE[@]}" up -d gateway worker-1 worker-2

curl -fsS http://127.0.0.1:8787/health
echo
curl -fsS http://127.0.0.1:8787/ready
echo
echo "Gateway is on 127.0.0.1:8787. Apache and n8n were not changed."
echo "Set TEST_ACCESS_TOKEN in this shell, then run the curl command in GO_LIVE_STEPS.md."
echo "After that request succeeds, run: $0 --switch-traffic"
echo "After the public request succeeds, run: $0 --stop-n8n"

if [[ "${1:-}" == "--switch-traffic" ]]; then
  cp -a "$PROXY" "$BACKUP"
  sed -i \
    -e 's#http://127.0.0.1:5678#http://127.0.0.1:8787#g' \
    -e 's#ws://127.0.0.1:5678#ws://127.0.0.1:8787#g' \
    "$PROXY"
  if ! apachectl configtest; then
    cp -a "$BACKUP" "$PROXY"
    echo "Apache config test failed. The proxy file was restored." >&2
    exit 1
  fi
  apachectl graceful
  echo "Apache now proxies n8n.avonixai.com to 127.0.0.1:8787. n8n is still running."
fi

if [[ "${1:-}" == "--stop-n8n" ]]; then
  docker compose -f /opt/n8n/docker-compose.yml stop
  echo "n8n containers are stopped. Volumes and /root/n8n-backup were kept."
fi
