import { AppError } from "@super-mcp/core";
import { EnvelopeCipher, type EncryptedEnvelope } from "./envelope.js";

/**
 * Key-encryption boundary. Production can supply a KMS-backed provider.
 * This module does not talk to AWS KMS and does not implement a cipher.
 */
export interface SecretKeyProvider {
  readonly currentKid: string;
  encrypt(plaintext: string, aad?: string): EncryptedEnvelope;
  decrypt(envelope: EncryptedEnvelope, expectedAad?: string): string;
  rotate(next: { kid: string; masterKeyBase64: string }): void;
  revoke(kid: string): void;
}

interface KeyMaterial {
  readonly cipher: EnvelopeCipher;
  revoked: boolean;
}

/** Test and single-node provider. Data keys still come from EnvelopeCipher. */
export class LocalSecretKeyProvider implements SecretKeyProvider {
  private readonly keys = new Map<string, KeyMaterial>();
  private current: string;

  constructor(initial: { kid: string; masterKeyBase64: string }) {
    this.current = initial.kid;
    this.keys.set(initial.kid, {
      cipher: new EnvelopeCipher({ masterKeyBase64: initial.masterKeyBase64, keyId: initial.kid }),
      revoked: false,
    });
  }

  get currentKid(): string {
    return this.current;
  }

  encrypt(plaintext: string, aad?: string): EncryptedEnvelope {
    const material = this.require(this.current);
    return material.cipher.encrypt(plaintext, aad);
  }

  decrypt(envelope: EncryptedEnvelope, expectedAad?: string): string {
    const kid = envelope.kid ?? this.current;
    const material = this.require(kid);
    if (material.revoked) {
      throw new AppError("REAUTH_REQUIRED", "Encryption key is revoked");
    }
    return material.cipher.decrypt(envelope, expectedAad);
  }

  rotate(next: { kid: string; masterKeyBase64: string }): void {
    if (this.keys.has(next.kid)) {
      throw new AppError("CONFLICT", "Key id already exists");
    }
    this.keys.set(next.kid, {
      cipher: new EnvelopeCipher({ masterKeyBase64: next.masterKeyBase64, keyId: next.kid }),
      revoked: false,
    });
    this.current = next.kid;
  }

  revoke(kid: string): void {
    const material = this.keys.get(kid);
    if (!material) throw new AppError("NOT_FOUND", "Encryption key not found");
    material.revoked = true;
    if (this.current === kid) {
      const replacement = [...this.keys.entries()].find(([id, key]) => id !== kid && !key.revoked);
      if (!replacement) throw new AppError("VALIDATION", "Cannot revoke the only active key");
      this.current = replacement[0];
    }
  }

  private require(kid: string): KeyMaterial {
    const material = this.keys.get(kid);
    if (!material) throw new AppError("VALIDATION", "Encryption key is not available");
    return material;
  }
}
