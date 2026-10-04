# Media security

The media subsystem is a typed capability plus the existing provider registry, authorization, policy, approval, verification, and audit. It is not an API that forwards an arbitrary provider payload.

## Rejected caller input

`baseUrl`, `endpoint`, `apiUrl`, `host`, `imageUrl`, `sourceUrl`, `path`, `command`, and `filePath` return `BLOCKED` before a provider call. Model ids that are not registered return `CAPABILITY_NOT_SUPPORTED`.

## Tenant isolation

Jobs, artifacts, bytes, and connections are loaded with the authenticated organization id. A cross-tenant id is `NOT_FOUND`. Postgres policies on `media_connections`, `media_jobs`, `media_objects`, and `media_artifacts` compare `organization_id` to `app_current_org()`. A query without that tenant context returns no rows. An update or delete from another tenant changes nothing.

## Provider responses

Provider messages, raw HTTP bodies, and authorization headers are not copied into tool results, job metadata, or audit events. The prompt is stored as a SHA-256 `promptHash`. Audit records the organization, actor, job, capability, provider, model, risk, policy result, approval id, artifact ids, verification state, estimated cost, and actual cost.

## Content policy

`MEDIA_PROVIDER_REJECTED` stops the job. The same request is not sent to a fallback provider to get around the rejection. Auth failure is also not a fallback. Fallback is only for an unavailable provider with the same registered capability.

## Transforms

Transformations use sharp with typed operations: resize, crop, format, and quality. There is no shell command, ImageMagick argument string, or caller path. Output edges above 2048 return `MEDIA_TRANSFORM_LIMIT_EXCEEDED`. Concurrent transforms are capped.

## Approval

When spend policy requires approval, the provider is not called until the approval matches the organization, provider, capability, model, prompt hash, size, output count, estimated cost, risk `HIGH`, and policy version `media-policy-1`. A mismatch returns `CONFLICT`. The same check runs again immediately before `generate()`.

## Secrets

Provider credentials stay in server configuration or the existing vault. The OpenAI adapter sends the key on the outbound request and does not return it. Connection-test failures are mapped to static error messages.
