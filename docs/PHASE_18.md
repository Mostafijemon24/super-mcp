# Phase 18 — Verified media and creative providers

Phase 18 adds a typed image system. It generates, transforms, stores, and verifies images. It is not a generic provider proxy.

The path is:

1. A tool call enters `ToolExecutor`.
2. Authorization and the existing policy engine run.
3. `MediaService` resolves a registered model and estimates cost in integer minor units.
4. A media provider executes a typed image operation, or the internal processor transforms an existing artifact.
5. Bytes are checked, stored, and checksummed before a job can be `COMPLETED`.

## Tools

| Tool | Risk | Permission |
| --- | --- | --- |
| `media.image.generate` | MEDIUM | `media.generate` |
| `media.image.transform` | LOW | `media.transform` |
| `media.job.status` | READ | `media.read` |
| `media.job.cancel` | LOW | `media.generate` |
| `media.artifact.inspect` | READ | `media.artifact.read` |
| `media.artifact.get` | READ | `media.artifact.read` |
| `media.artifact.verify` | READ | `media.artifact.read` |
| `media.provider.connection.test` | READ | `media.provider.manage` |

`media.image.generate` is MEDIUM at the tool boundary. The media spend policy raises an approval requirement when the estimate, output count, or long edge crosses the tenant threshold. There is no `media.admin`, `media.request`, or URL download tool.

## Providers

`ProviderRegistry` has one media entry, `media`. Image adapters implement `MediaProvider` inside `@super-mcp/media`. The live adapter is OpenAI Images (`openai-images`, model `gpt-image-1`, host `api.openai.com`). Tests use `FakeMediaProvider` and do not call a billed API.

## Durability

Migration `0006_media.sql` adds `media_connections`, `media_jobs`, `media_objects`, and `media_artifacts`, each with row-level security. Job and artifact bytes survive a process restart. Unit tests use `MemoryMediaStore` with the same interface.

## What this phase does not do

Video, audio, music, voice, face swap, deepfakes, arbitrary model servers, generic provider HTTP, remote URL transforms, webhooks, and automatic publishing are out of scope. See `docs/MEDIA_LIMITATIONS.md`.
