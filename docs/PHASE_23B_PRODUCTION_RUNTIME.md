# Phase 23B — production runtime

This phase prepares the workstation repository. It does not deploy to Hostinger, stop n8n, or configure a real identity provider.

## Authentication

Super MCP is an OAuth 2.1 resource server. It validates access tokens and does not mint them. Login, consent, and token issuance stay on an external OpenID Connect authorization server. Auth0, Keycloak, Cognito, Clerk, or any other issuer with a JWKS document can be used. There is no vendor-specific adapter and no username/password login in this repository.

`TokenVerifier` checks the signature, `iss`, audience (`AUTH_RESOURCE`, RFC 8707), and expiry. It reads `sub`, `scope` or `scp`, and optional `organization_id` / `org_id` / `org`, `account_id` / `acct`, and `client_id` / `azp`.

The gateway does not run the authorization-code redirect. PKCE in this repository is for outbound provider connections, not for the gateway's own login. There is no gateway callback URL. The MCP client uses the discovered authorization and token endpoints. `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` are not gateway settings.

A deployed gateway (`SUPER_MCP_ENVIRONMENT=staging` or `production`) refuses to listen unless `AUTH_ISSUER`, `AUTH_JWKS_URI`, `AUTH_AUTHORIZATION_ENDPOINT`, and `AUTH_TOKEN_ENDPOINT` are all set. Development may still boot without them; `/mcp` then returns 401. That development fallback is not a production mode.

Required production values, with no secrets in git, are listed in `.env.production.example`.

AUTH_PROVIDER_REQUIRED: an external OIDC issuer. None is configured in this repository.

## Gateway

Production entrypoint: `node apps/mcp-gateway/dist/server.js`.

`GET /health` reports process liveness. `GET /ready` returns 200 only when authorization is enabled, `MASTER_ENCRYPTION_KEY` decodes to 32 bytes, PostgreSQL answers, and `control_executions` exists. Missing optional provider credentials do not fail readiness. SIGTERM and SIGINT close the HTTP server.

## Worker

Production entrypoint: `node packages/operations/dist/worker-main.js`.

The process uses `SystemClock`, `PgControlStore`, and `ControlPlane`. It discovers the next organization with `control_next_organization`, then claims and executes under that tenant. No organization, user, connection, provider, or tool is hardcoded.

`SUPER_MCP_WORKER_CONCURRENCY` overrides the existing default of 2. Heartbeat must stay shorter than the lease. Two processes share PostgreSQL. Claim uses `FOR UPDATE SKIP LOCKED`.

The default effect does not call a provider. A provider error follows the existing retry and dead-letter path. Unknown mutations are not marked completed on shutdown.

SIGTERM and SIGINT stop new claims, let the current execution finish or lose its lease under the existing fencing rules, and close the database pool. A health file can be written to `SUPER_MCP_WORKER_HEALTH_FILE`. It contains process status only.

## Database

`DATABASE_URL` is the `supermcp_app` role. RLS applies. `MIGRATION_DATABASE_URL` is the owner role and is used only by `node packages/database/dist/cli/migrate.js`.

`control_next_organization` returns an organization id for claimable work. Later reads and writes still use tenant RLS. The n8n database is not used.

`deploy/postgres-init.sh` creates the app role from `SUPERMCP_APP_PASSWORD` when the Postgres container is first initialized. The password is not stored in git.

## Environment

See `.env.production.example`. Deployed processes set `SUPER_MCP_ENVIRONMENT` to `staging` or `production`. `NODE_ENV` does not select that value.

## Secrets

| Name | Where it lives |
| --- | --- |
| `MASTER_ENCRYPTION_KEY` | Server secret file, mode 600. Generate with `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"`. AES-256-GCM envelope key, 32 bytes, base64. Rotate with `SecretKeyProvider.rotate`. Do not commit it. |
| `DATABASE_URL`, `MIGRATION_DATABASE_URL` | Server secret file. |
| `AUTH_ISSUER`, `AUTH_JWKS_URI`, `AUTH_AUTHORIZATION_ENDPOINT`, `AUTH_TOKEN_ENDPOINT`, `AUTH_RESOURCE` | IdP configuration. Endpoints are not bearer tokens. |
| Provider credentials | Not required for this phase. |

## Deployment

`deploy/docker-compose.production.yml` starts Postgres, one migration command, the gateway, worker 1, and worker 2. Postgres is not published. The gateway port is bound to `127.0.0.1`. The image is `apps/mcp-gateway/Dockerfile`, pinned to Node 22.23.3. Record the image digest when it is built on the server. This phase does not build it on Hostinger.

## Health

Gateway: `GET /health` and `GET /ready`.

Worker: local health file, checked by `node packages/operations/dist/worker-healthcheck.js`. No public worker port.

## Shutdown

Gateway `server.close`. Worker `stop()` plus pool `close`. An expired lease can be claimed by the other worker. Fencing rejects the old owner.

## Security

RLS, authorization, policy, approval, verification, and audit stay in the existing control plane. A deployed gateway without the external issuer does not start. The worker does not grant `operations.execute` unless the actor has an active membership. Provider calls are not added.

## Provider Credentials

Provider credentials are not required for this runtime-preparation phase.
