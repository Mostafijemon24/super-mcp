# Dead-letter recovery

Detection: state `DEAD_LETTER` and audit action `dead_letter`. The row is kept until `deadLetterRetentionMs`.

Containment: the worker will not claim it again.

Recovery: an actor with `operations.recover` may `retry-safe` only when the execution is idempotent and the provider was not sent. Otherwise `reconcile`, `cancel`, or `resolve`. A viewer receives `FORBIDDEN`.

Verification: unauthorized recover does not change state. A sent mutation recover does not call the provider.

Post-incident: the audit outcome is a hash of the reason, not the reason text when the reason was rejected, and never a secret.
