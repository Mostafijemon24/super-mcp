# AWS accounts and regions

`aws.accounts.list` returns every connected account for the organization:

```text
connectionId, accountId, partition, roleArn, roleName, regions
```

It does not call STS and does not return credentials. There is no IAM account alias
lookup (`iam:ListAccountAliases` is not part of this phase). `roleName` is the role
name from the ARN.

`aws.connection.test` assumes the approved role and returns `GetCallerIdentity`
(`accountId`, `arn`, `userId`) plus `consistency: OBSERVED`. The caller ARN is not a
secret. Session material is not copied into the tool result.

## Regions

Approved regions are stored on the connection at connect time (`regions` in the
complete payload). The allowlist of known region codes is `AWS_REGIONS` in
`packages/aws/src/regions.ts`. A region that is not in that set fails closed.

| Input | Result |
| --- | --- |
| Omitted, one approved region | That region |
| Omitted, zero or many approved regions | `REQUIRES_INPUT` |
| Known and approved | Used as given |
| Known but not approved | `FORBIDDEN` |
| Unknown | `VALIDATION` |

EC2, ECS, ECR, CloudWatch, CloudFormation, and health require a resolved region.
S3 bucket region is read from `GetBucketLocation` after the bucket name is found in
the connection's bucket list. An unknown bucket does not call `GetBucketLocation`.
Empty `LocationConstraint` is reported as `us-east-1` (AWS convention). `EU` is
reported as `eu-west-1`.
