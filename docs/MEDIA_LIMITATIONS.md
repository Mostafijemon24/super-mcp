# Media limitations

These are the boundaries of the Phase 18 implementation.

- Only images are implemented. There is no video, audio, music, voice, face swap, or deepfake tool.
- The live adapter is OpenAI Images for `gpt-image-1`. Without `OPENAI_API_KEY` and `DATABASE_URL`, the gateway logs `LIVE MEDIA PROVIDER CREDENTIALS NOT CONFIGURED` and does not enable the vertical. Tests use the fixture provider. They do not invent a live generation.
- Startup never calls the image generation endpoint.
- There is no webhook receiver and no `media.webhook.forward`. Async providers are polled, and polling stops at `maxPolls`.
- SVG is rejected. Animated and executable formats are not accepted.
- Callers cannot pass an image URL or a remote source. Transforms take an artifact id that the organization already owns.
- Transforms run in-process with sharp. They are not sent to an external model, and a private artifact is not uploaded to a second provider.
- There is no shell, ImageMagick command, local model loader, or custom model server URL.
- Cancellation exists only when the adapter sets `supportsCancel`. OpenAI Images does not.
- A local `EXPIRED` or `UNKNOWN` job does not cancel the provider and does not start a replacement paid job.
- Bytes are stored in Postgres `media_objects` (or the in-memory store in tests), not in a public object bucket. There is no separate S3 client in this phase.
- The prompt is kept only as a SHA-256 hash. Full prompt text is not in the audit log.
- Actual cost stays `UNKNOWN` unless the provider reports an integer. The OpenAI adapter does not parse a billed amount from the response.
- Generated media is not uploaded to WordPress and is not published anywhere. Publishing remains a separate capability.
- Connection tests list models. They do not create an image.
- The default spend limits are process configuration. A caller cannot override them inside the tool input.
