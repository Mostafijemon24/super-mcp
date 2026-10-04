# Media jobs

Every generation and transformation has a job id from `prefixedId("smcp_media_job")`. The job belongs to one organization, actor, provider, and capability.

## States

`CREATED`, `VALIDATING`, `APPROVAL_REQUIRED`, `APPROVED`, `QUEUED`, `RUNNING`, `VERIFYING`, `COMPLETED`, `FAILED`, `CANCELED`, `EXPIRED`, `VERIFICATION_FAILED`, and `UNKNOWN`.

Terminal states are `COMPLETED`, `FAILED`, `CANCELED`, `EXPIRED`, and `VERIFICATION_FAILED`. A terminal job is not overwritten by a later attempt. A new attempt is a new job, unless the same client idempotency key returns the existing row.

`UNKNOWN` means the provider state could not be determined. The service does not start another paid generation for that fingerprint.

An HTTP success from a provider is not `COMPLETED`. Completion happens only after artifact verification.

## Allowed moves

`CREATED` can become `VALIDATING` or `FAILED`. `VALIDATING` can become `APPROVAL_REQUIRED`, `APPROVED`, or `FAILED`. `APPROVAL_REQUIRED` can become `APPROVED`, `FAILED`, or `CANCELED`. `APPROVED` can become `QUEUED` or `FAILED`. `QUEUED` can become `RUNNING`, `FAILED`, `CANCELED`, or `EXPIRED`. `RUNNING` can become `VERIFYING`, `FAILED`, `CANCELED`, `EXPIRED`, or `UNKNOWN`. `VERIFYING` can become `COMPLETED`, `VERIFICATION_FAILED`, or `FAILED`. `UNKNOWN` can become `VERIFYING`, `FAILED`, `EXPIRED`, or `CANCELED`. Any other move returns `CONFLICT`.

## Status and polling

`media.job.status` returns the job id, state, provider, capability, timestamps, artifact count, estimated cost, actual cost, and a failure code when one exists. It does not return secrets.

While a job is `RUNNING`, `QUEUED`, or `UNKNOWN`, status reads the provider job. Each read increments `polls`. After more than `maxPolls` reads (default 3) while the provider is still running, the local job becomes `EXPIRED` with `MEDIA_JOB_TIMEOUT`. That does not mean the provider stopped, and it does not start a replacement generation.

If the provider later reports `COMPLETED`, status materializes the artifact once. If the provider reports `FAILED`, the local job becomes `FAILED`. If the provider reports `UNKNOWN`, the local job stays `UNKNOWN`.

## Cancellation

`media.job.cancel` calls the provider only when `supportsCancel` is true. Otherwise it returns `CAPABILITY_NOT_SUPPORTED`. A canceled job stays `CANCELED` even if a later status read would otherwise see provider success.

## Idempotency

The fingerprint covers provider, model, prompt, size, quality, format, background, and output count, scoped to the organization. A matching non-terminal job is returned instead of generating again. A client `idempotencyKey` is unique per organization and capability. The same key with a different fingerprint returns `CONFLICT`. Another organization can use the same key for its own job.

A failed, canceled, expired, or verification-failed fingerprint does not block a new explicit request. The same client key still returns that existing job so a paid call is not repeated by retrying the key.

## Recovery

`PgMediaStore` keeps the job. A new `MediaService` on the same store reconciles a `RUNNING` job from the provider job id and does not call `generate()` again.

## Cleanup

`cleanup()` marks non-terminal jobs past `expiresAt` as `EXPIRED`. It does not delete `COMPLETED` artifacts.
