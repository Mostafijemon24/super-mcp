# Cloudflare security

## Isolation

Every connection is tenant-scoped. Cross-tenant connection ids are `NOT_FOUND`
without a Cloudflare call. Zone and account references that are not on the
connection are `NOT_FOUND` without a call. Multiple connections require
`connectionId`.

## Token handling

The token lives in the credential vault. `discoverAccount` does not copy it into
JSONB. The client sets only `authorization` and `accept`. `cfat_…` values are
redacted by the shared redactor. Gateway `GET` callbacks do not echo query tokens.

## Endpoint

`new CloudflareApiClient({ endpoint })` throws. `assertSafeUrl` allowlists
`api.cloudflare.com` and disables redirects on the fetch transport.

## Tests

`client.test.ts` checks the bearer header, the absence of `X-Auth-Key`, single-shot
429 handling, the page cap, endpoint rejection, and that worker listing does not
request script content.

`cloudflare.e2e.test.ts` checks zone isolation, ambiguous zones, multi-account
`REQUIRES_INPUT`, missing scope, cross-tenant ids, revoked tokens, worker/R2
metadata, health `OBSERVED`, and that `cloudflare.connect` is not granted to
VIEWER.
