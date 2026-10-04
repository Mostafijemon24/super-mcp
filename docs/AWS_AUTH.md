# AWS authentication

## Verified assumptions (October 2026)

AWS documents third-party access as an IAM role plus STS `AssumeRole`, not a shared
IAM user access key. The caller must pass `ExternalId`. The external ID is generated
by the third party (here, Super MCP), unique per connection attempt, and required by
the role trust policy. Temporary credentials are short-lived. Default session length
requested by Super MCP is 3600 seconds (900 seconds for the connect probe and health
check). Credentials are not reused after `expiration - 60s`.

STS endpoint is the partition's global endpoint (`us-east-1`, `cn-north-1`, or
`us-gov-west-1`). Service endpoints come from the AWS SDK regional tables. Tool
input cannot set `endpoint`.

## ADR — Temporary credential strategy

1. `POST /connections/aws/begin` returns an IAM console URL whose query string
   carries `external_id`. That id is the hex SHA-256 of the server-side PKCE
   verifier (base64url is not used, because AWS external IDs reject `_`).
2. The customer creates a role that trusts the Super MCP platform account and
   requires `sts:ExternalId`.
3. `POST /connections/aws/complete` sends `roleArn` in the JSON body (not the query
   string), plus optional `regions` and `services`.
4. Before the role is stored, Super MCP calls `AssumeRole` **without** an external
   id. If that call succeeds, the role is refused. This is the confused-deputy check
   from the IAM third-party access guide.
5. A second `AssumeRole` includes the external id. `GetCallerIdentity` must report
   the same 12-digit account as the role ARN.
6. The vault record is `{ accessToken: externalId, roleArn, accountId, partition,
   allowedRegions, allowedServices, scopes }`. Temporary access keys, secret keys,
   and session tokens are not stored. `expiresAt` is 0 because the external id is
   not an AWS session. Sessions are cached in process memory and re-assumed when
   they expire.
7. Disconnect deletes the vault record. It does not delete the customer's IAM role.

Platform credentials `AWS_PLATFORM_ACCESS_KEY_ID` and `AWS_PLATFORM_SECRET_ACCESS_KEY`
(optional `AWS_PLATFORM_SESSION_TOKEN`) identify Super MCP to STS. They are
deployment configuration, like the GitHub App private key. They are not customer
keys, they are not written to connection JSON, and the SDK client does not fall
through to the ambient credential chain. If they are missing, the gateway logs
`LIVE AWS CREDENTIALS NOT CONFIGURED` and does not mount the vertical.

## Role binding

Tools do not accept an arbitrary role. `AwsSessionBroker` compares any requested
role ARN and account id with the connection **before** `AssumeRole`. A mismatch is
`NOT_FOUND`.
