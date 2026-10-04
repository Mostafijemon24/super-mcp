# Media provider contract

`MediaProvider` exposes typed operations:

- `connectionTest()` checks credentials without creating an image.
- `estimate(request)` returns an integer minor-unit cost.
- `generate(request)` accepts a `GenerateRequest`.
- `getJob(providerJobId)` returns a normalized job.
- `cancel(providerJobId)` is implemented only when `supportsCancel` is true.

There is no `request`, `rawRequest`, `fetch`, or caller-supplied `baseUrl`, `endpoint`, `apiUrl`, or `host`.

## Request

A generation request has `prompt`, `model`, `size`, `quality`, `format`, `background`, and `outputCount`. The prompt is sent as the user wrote it. The service does not add a brand, style, subject, or size instruction.

`model` must be a registered id on that provider. Size, quality, format, and background must be on that model's allowlist. `outputCount` defaults to 1 and cannot exceed the model's `maxOutputs`.

## Result

`ProviderJobResult` carries a provider job id, a state, optional artifact bytes or a URL, an optional integer actual cost, and an optional retry delay. The `message` field is data. The service drops it and never executes it.

## OpenAI Images

`OpenAiImageProvider` pins requests to `https://api.openai.com`.

- Connection test: `GET /v1/models`.
- Generation: `POST /v1/images/generations` with `model`, `prompt`, `size`, `n`, `quality`, `output_format`, and `background`.
- Registered model: `gpt-image-1`.
- Sizes: `1024x1024`, `1536x1024`, `1024x1536`.
- Qualities: `low`, `medium`, `high`.
- Formats: png, jpeg, webp.
- Backgrounds: `opaque`, `transparent`.
- Cancellation is not supported. `cancel()` returns `CAPABILITY_NOT_SUPPORTED`.
- `getJob()` returns `UNKNOWN` because the Images API used here is synchronous. The local job still goes through verification.

HTTP 401 and 403 become `MEDIA_PROVIDER_AUTH_REQUIRED`. HTTP 429 becomes `MEDIA_PROVIDER_RATE_LIMITED`. HTTP 400 becomes `MEDIA_PROVIDER_REJECTED`. Other failures become `MEDIA_PROVIDER_UNAVAILABLE`. The API key is not copied into the error.

## Fixture provider

`FakeMediaProvider` and model `fixture-image` are for tests. Sizes are `64x64` (40 minor units) and `128x128` (400 minor units). Modes cover success, async completion, failure, timeout, rate limit, invalid bytes, an oversized header, rejection, unknown state, auth failure, unavailability, and a URL download. It does not bill a vendor.
