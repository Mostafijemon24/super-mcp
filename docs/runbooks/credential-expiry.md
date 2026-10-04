# Credential expiry or compromise

Detection: executions fail `REAUTH_REQUIRED`. Secret decrypt throws for a revoked key.

Containment: revoke the connection in the live world and revoke the key id. Cached use must fail the next revalidation.

Recovery: rotate the credential in `CredentialVault`. New executions use the new value. In-flight sent mutations stay `UNKNOWN` until `reconcile`.

Verification: audit `secret_access` contains purpose and connection id and not the secret. Old key decrypt fails. New key decrypt succeeds.

Post-incident: record who revoked the key. Do not paste the secret into the recovery reason. Reasons containing `sk-`, `bearer`, or `password` are rejected.
