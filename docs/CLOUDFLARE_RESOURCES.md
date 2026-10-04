# Cloudflare resources

Zones and accounts discovered at connect time are the authorization boundary.
`cloudflare.dns.records.list` resolves the zone against that list before any HTTP
call. A zone id that was not discovered is `NOT_FOUND` and does not hit the API, so
a token that could technically see another zone is not treated as authorized for it.
Two zones with the same name produce `REQUIRES_INPUT`. Two accounts produce
`REQUIRES_INPUT` for account-scoped tools (Workers, R2) until `accountId` is passed.

Worker get filters the metadata list. The client has no method that fetches
`/workers/scripts/{name}` script content. R2 get filters the bucket list. Paths
containing `/objects` are not requested.

DNS record content is returned because it is the record. It is not written to logs
by the client. The API token must still never appear beside it; tests assert the
token is absent from audit and tool output.

Pagination uses `page` / `per_page=50` and stops at 10 pages or 500 items.
HTTP 429 is `RATE_LIMITED` with no retry. HTTP 502/503/504 is retried once.
`cf-ray` is kept as `requestId` when present. Response bodies are not copied into
errors.
