# Media architecture

Image work stays inside the existing execution pipeline:

```
AI host
  → MCP gateway
  → ToolExecutor
  → Authorization
  → PolicyEngine
  → MediaService
  → ProviderRegistry provider "media"
  → MediaProvider or internal sharp processor
  → MediaStore
  → verification
  → audit events
```

`MediaService` is the only component that calls a media provider. Gateway code does not call the provider during startup.

## Selection

The connection names the provider. `plan()` checks that provider's registered model, size, format, quality, background, and output count. An unsupported value returns `CAPABILITY_NOT_SUPPORTED` or `VALIDATION`. The service does not substitute a smaller size, a cheaper model, or a different format.

A second provider is used only when the primary returns unavailable, the fallback is allowed, and the fallback supports the same model and request. Auth failure, content rejection, missing approval, and a different feature do not fall through.

## Two execution modes

- `PROVIDER` — image generation through a registered adapter.
- `INTERNAL` — resize, crop, format conversion, and quality change through sharp. The original bytes are not uploaded to another provider.

## Normalized result

Callers receive a job id, state, provider, capability, execution mode, artifact metadata, estimated cost, and actual cost. Actual cost is the string `UNKNOWN` when the provider does not report an integer. Provider JSON, headers, and messages are not returned.
