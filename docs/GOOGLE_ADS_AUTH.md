# Google Ads — Authentication & OAuth

Google Ads uses **OAuth 2.0 authorization-code + PKCE** via the shared
`OAuthConnectionProvider` base class. Nothing here reinvents authentication — it
specializes the generic connection flow for Google.

## OAuth model

- **Flow**: authorization code + **PKCE** (`code_challenge`/`code_verifier`).
- **Scope** (least privilege): `https://www.googleapis.com/auth/adwords` — the
  single scope the Google Ads API requires. No broader Google scopes are
  requested.
- **Extra authorization parameters** (added by `GoogleAdsOAuthProvider.buildAuthorizationUrl`):
  - `access_type=offline` — to receive a refresh token.
  - `prompt=consent` — to ensure a refresh token is issued on re-consent.
  - `include_granted_scopes=true`.
- **Endpoints** (`api-version.ts → GOOGLE_OAUTH`):
  - Authorization: `https://accounts.google.com/o/oauth2/v2/auth`
  - Token: `https://oauth2.googleapis.com/token`
  - Revocation: `https://oauth2.googleapis.com/revoke`

## The handshake

1. **Begin** (`POST /connections/google-ads/begin`, authenticated):
   `ConnectionManager.beginConnection` generates `state` + `code_verifier`,
   persists them in `oauth_pending_authorizations` (keyed by `state`, with
   `expires_at`), and returns the Google authorization URL.
2. **Redirect**: the user consents at Google.
3. **Callback** (`GET /connections/google-ads/callback?code=…&state=…`,
   unauthenticated by design — it is identified by the single-use `state`):
   `ConnectionManager.completeConnection` looks up and **deletes** the pending
   row (single-use), exchanges the code + verifier for tokens, discovers the
   account, encrypts the credentials, and creates the `connections` row.

The pending-authorization store (`PgPendingAuthorizationStore`) consumes each
`state` exactly once (`DELETE … RETURNING`), preventing replay.

## Token handling (hard rules)

- **Access tokens** are encrypted at rest via `CredentialVault` (AES-256-GCM,
  AAD = `org:ref`). They are **never** stored plaintext.
- **Refresh tokens** are **never** exposed to the frontend or AI hosts. They live
  only in the encrypted credential blob in the owner database.
- Tokens are **never** placed in URLs.
- Authorization codes and tokens are **never** logged. Error normalization
  (`errors.ts`) only ever surfaces `{category, status, googleRequestId}`.
- **Refresh**: `ConnectionManager.getAccessToken` refreshes using the stored
  refresh token when the access token is expired; the new access token is
  re-encrypted. If Google reports the grant revoked, the normalizer returns
  `CONNECTION_REVOKED` and the connection is marked accordingly.
- **Disconnect** revokes at Google's revocation endpoint and deletes the stored
  credentials + connection.

## Developer token

The Google Ads **developer token** is **provider configuration**, not an
end-user credential:

- Supplied via `GOOGLE_ADS_DEVELOPER_TOKEN` (server environment only).
- Sent as the `developer-token` request header by `GoogleAdsClient`.
- **Never** exposed to AI hosts or the frontend, and **never** logged.
- The `GoogleAdsClient` constructor refuses to build without it.

## Relevant environment

| Variable | Purpose |
| --- | --- |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Provider developer token (required) |
| `GOOGLE_OAUTH_CLIENT_ID` | OAuth client id (required) |
| `GOOGLE_OAUTH_CLIENT_SECRET` | OAuth client secret (web-app clients) |
| `GOOGLE_ADS_API_VERSION` | Override pinned API version (default `v25`) |

If any required value is missing, the vertical reports **"LIVE GOOGLE ADS
CREDENTIALS NOT CONFIGURED"** and is not mounted — it does **not** fake success.
