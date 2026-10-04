# Provider outage

Detection: alert `provider_failure` with `PROVIDER_TIMEOUT` or `CIRCUIT_OPEN`. `rate_limit` rises while the circuit is open.

Containment: the circuit stops further calls for `circuitOpenMs`. Idempotent reads use backoff. Mutations go to `UNKNOWN`.

Recovery: after the provider is healthy, `retry-safe` only for reads or unsent idempotent work. Sent mutations use `reconcile`.

Verification: effect call count does not jump when the circuit is open. Unknown rows are not `COMPLETED`.

Post-incident: audit `dead_letter` or `unknown` without response bodies.
