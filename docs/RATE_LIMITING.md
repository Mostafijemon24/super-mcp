# Rate limiting

Limits apply to global, organization, actor, provider, connection, and capability. Keys are internal ids (`org:<id>`, `actor:<id>`, `provider:<id>`). URLs, secrets, and plan ids are not keys.

The bucket refills over `rateWindowMs` and never holds more than `burst` tokens. `burst` must be less than or equal to `rateLimit`. Missing config uses the restrictive defaults (burst 5, rate 20).

Administrative recovery and status reads use the same actor bucket. A failing provider opens a circuit after `circuitFailures` and stops calls until `circuitOpenMs`. Retry delays are exponential with deterministic jitter, bounded by `maxAttempts` and `maxRetryDurationMs`.
