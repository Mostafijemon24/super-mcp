# AWS security

## Tenant and account isolation

`ConnectionManager.getConnection(id, organizationId)` scopes every read. Another
organization's connection id is `NOT_FOUND` and does not call STS. A requested
`accountId` or role ARN that is not the one stored on the connection is `NOT_FOUND`
before `AssumeRole`.

## Endpoints

`createSdkAwsControlPlane({ endpoint })` throws. Clients are constructed with a
region from `AWS_REGIONS` or the partition signing region. `followRegionRedirects`
is false for S3. There is no shell execution (`child_process` is not used).

## Secrets

Temporary credentials exist only inside `AwsSessionBroker`. The vault holds the
external id and the role ARN. Tool results and audit records are covered by tests
that fail if the fake access key, secret, session token, or external id appears.
Redaction matches `AKIA…`, `ASIA…`, and the key names `secretAccessKey`,
`sessionToken`, and `externalId`.

CloudFormation output values are dropped. S3 object bytes are not requested.

## Tests

`aws.foundation.test.ts` and `aws.e2e.test.ts` cover external-id derivation, the
confused-deputy refusal, credential expiry and re-assumption, unapproved roles,
cross-account ids, unknown and unapproved regions, missing scope, cross-tenant
connection ids, ambiguous instance names, unknown buckets and stacks (no follow-up
API), endpoint override, throttling, and the absence of generic tool ids.
