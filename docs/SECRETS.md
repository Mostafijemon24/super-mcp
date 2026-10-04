# Secrets

`CredentialVault` remains the credential store. Phase 22 adds `SecretKeyProvider` in `@super-mcp/security`. `LocalSecretKeyProvider` wraps the existing `EnvelopeCipher` (AES-256-GCM envelope encryption). No new cipher, password hash, or key derivation is implemented.

New writes use `currentKid`. Older envelopes keep their `kid` and decrypt until that key is revoked. Revocation refuses decrypt even if the key bytes are still in the provider. Active executions are not rewritten in place.

`noteSecretAccess` records actor, connection, and purpose. The secret argument is not written to the audit row. Backups are encrypted with the organization id as additional authenticated data, so another tenant cannot decrypt the snapshot.

Rotation of a credential value stays on `CredentialVault.rotate`. New executions read the current record. A revoked connection fails revalidation with `REAUTH_REQUIRED` before the provider call.
