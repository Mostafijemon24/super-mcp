# Meta Ads — Authentication & Token Lifecycle

Meta Ads is an OAuth/API provider (shape B) that **reuses** the generic OAuth
infrastructure — it does not create a second Meta auth system (§3, §32).

## The key difference from Google: no refresh tokens (§32)

Google issues a refresh token and short-lived access tokens. **Meta does not.**
Meta's model is:

1. Authorization-code + PKCE via Facebook Login → a **short-lived** user token (~1h).
2. Exchange the short-lived token for a **long-lived** token (~60 days) via
   `GET /{version}/oauth/access_token?grant_type=fb_exchange_token` (requires the
   app id + secret).
3. "Refresh" = re-exchange the still-valid long-lived token for a fresh one. Once
   expired, **re-authorization is required** (`REAUTH_REQUIRED`).

`MetaOAuthProvider` models this exactly — it overrides `exchangeCode` (to upgrade
to long-lived) and `refresh` (to re-extend, or demand re-auth on expiry). **No
Google-style refresh-token semantics are invented.** `ConnectionManager.getAccessToken`
transparently re-extends a near-expiry long-lived token.

## OAuth parameters

- **Authorization dialog**: `https://www.facebook.com/v26.0/dialog/oauth` (scopes comma-separated).
- **Token endpoint**: `https://graph.facebook.com/v26.0/oauth/access_token`.
- **Scopes** (least privilege, §33):
  - `public_profile` — identify the user
  - `business_management` — discover Business Portfolios / assets
  - `ads_read` — read accounts, campaigns, ad sets, ads, insights
  - `ads_management` — create/update (mutation). A read-only connection omits this.

## App credentials vs tenant connection (§50)

`META_APP_ID` / `META_APP_SECRET` are **provider/platform** configuration, stored
in env, used only for the long-lived token exchange. They are **never** tenant
credentials and are never stored in tenant records. The per-tenant long-lived
token is encrypted at rest in the `CredentialVault` (AES-256-GCM, AAD = `org:ref`),
never logged, never in URLs exposed to clients.

## Connection endpoints (minimal)

| Method | Path | Auth |
| --- | --- | --- |
| POST | `/connections/meta-ads/begin` | yes |
| GET | `/connections/meta-ads/callback` | no (single-use state) |
| GET | `/connections/meta-ads` | yes |
| POST | `/connections/meta-ads/:id/select` | yes |
| POST | `/connections/meta-ads/:id/disconnect` | yes |

## Connection test (§45)

`metaads.connection.test` performs a **real** authorized call (`GET /me` +
resolving the selected ad account). A stored token is NOT proof of a healthy
connection.

## Disconnect (§46)

Disconnect destroys the stored credential (so the connection cannot be reused) and
is best-effort on upstream revocation. **Audit history is never deleted.**

## Live credentials (§60)

When Meta is not configured the gateway logs **"LIVE META ADS CREDENTIALS NOT
CONFIGURED"** and the Meta tools/endpoints are not mounted. Contract tests use an
injected transport; nothing is faked as live.
