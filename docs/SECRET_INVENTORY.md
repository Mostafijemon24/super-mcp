# Secret inventory

This list records names, owners, purpose, rotation, and storage. It does not contain secret values.

| Name | Owner | Purpose | Rotation | Storage |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | operator | App role connection for request and worker traffic. RLS applies. | Rotate the role password, then restart processes with the new URL. | Secret store. Not git. |
| `MIGRATION_DATABASE_URL` | operator | Owner role for forward migrations only. | Same as the database password. Used only by the migration process. | Secret store. Not git. |
| `MASTER_ENCRYPTION_KEY` | operator | 32-byte key for `LocalSecretKeyProvider` when no external KMS is configured. | `SecretKeyProvider.rotate`. Old `kid` decrypts until revoke. | Secret store. Not git. |
| `AUTH_ISSUER`, `AUTH_JWKS_URI`, `AUTH_AUTHORIZATION_ENDPOINT`, `AUTH_TOKEN_ENDPOINT`, `AUTH_REVOCATION_ENDPOINT`, `AUTH_RESOURCE` | operator | External authorization server. The gateway does not mint access tokens. | Follow the IdP. | Configuration. Endpoints are not bearer tokens. |
| Provider OAuth client secrets and refresh material | operator | GitHub, Google, Meta, AWS, Cloudflare, WordPress, media, and federation connections. | `CredentialVault.rotate`. Revoked connections fail with `REAUTH_REQUIRED`. | `CredentialVault` ciphertext. Not logs, git, or images. |
| Webhook or connector HMAC secrets | operator | WordPress connector pairing and heartbeat verification. | Rotate in the vault and the connector together. | `CredentialVault`. |

Production values are not in `.env`, source, Docker build args, or this document. `.env.example` contains empty or local placeholders only.
