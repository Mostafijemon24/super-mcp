import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { AppError } from "@super-mcp/core";

/**
 * Envelope encryption (§35, §69).
 *
 * A master Key-Encryption-Key (KEK) never encrypts data directly. Instead, each
 * secret gets a fresh random Data-Encryption-Key (DEK); the DEK encrypts the
 * plaintext, and the KEK wraps the DEK. This limits blast radius and enables
 * KEK rotation without re-encrypting every record's payload (§36).
 *
 * All ciphertext uses AES-256-GCM (authenticated encryption).
 */

const ALGO = "aes-256-gcm";
const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM standard nonce length
const ENVELOPE_VERSION = 1;

export interface EncryptedEnvelope {
  readonly v: number;
  /** base64 of KEK-wrapped DEK */
  readonly dek: string;
  readonly dekIv: string;
  readonly dekTag: string;
  /** base64 of DEK-encrypted payload */
  readonly ct: string;
  readonly iv: string;
  readonly tag: string;
  /** Optional Additional Authenticated Data bound to the ciphertext. */
  readonly aad?: string;
  /** Identifier of the KEK used, to support rotation. */
  readonly kid?: string;
}

export interface EnvelopeCipherOptions {
  /** Base64-encoded 32-byte master key. */
  readonly masterKeyBase64: string;
  /** Key id for rotation bookkeeping. */
  readonly keyId?: string;
}

export class EnvelopeCipher {
  private readonly kek: Buffer;
  private readonly keyId: string | undefined;

  constructor(options: EnvelopeCipherOptions) {
    const kek = Buffer.from(options.masterKeyBase64, "base64");
    if (kek.length !== KEY_BYTES) {
      throw new AppError(
        "VALIDATION",
        `MASTER_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes, got ${kek.length}`,
      );
    }
    this.kek = kek;
    this.keyId = options.keyId;
  }

  /** Generate a fresh base64 master key (for provisioning / rotation). */
  static generateMasterKey(): string {
    return randomBytes(KEY_BYTES).toString("base64");
  }

  encrypt(plaintext: string, aad?: string): EncryptedEnvelope {
    const dek = randomBytes(KEY_BYTES);

    // Encrypt payload with the DEK.
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGO, dek, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    // Wrap the DEK with the KEK.
    const dekIv = randomBytes(IV_BYTES);
    const wrap = createCipheriv(ALGO, this.kek, dekIv);
    const wrapped = Buffer.concat([wrap.update(dek), wrap.final()]);
    const dekTag = wrap.getAuthTag();

    return {
      v: ENVELOPE_VERSION,
      dek: wrapped.toString("base64"),
      dekIv: dekIv.toString("base64"),
      dekTag: dekTag.toString("base64"),
      ct: ct.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ...(aad ? { aad } : {}),
      ...(this.keyId ? { kid: this.keyId } : {}),
    };
  }

  decrypt(envelope: EncryptedEnvelope, expectedAad?: string): string {
    if (envelope.v !== ENVELOPE_VERSION) {
      throw new AppError("VALIDATION", `Unsupported envelope version: ${envelope.v}`);
    }
    if (expectedAad !== undefined && envelope.aad !== expectedAad) {
      throw new AppError("VALIDATION", "AAD mismatch on encrypted envelope");
    }

    // Unwrap DEK.
    const unwrap = createDecipheriv(ALGO, this.kek, Buffer.from(envelope.dekIv, "base64"));
    unwrap.setAuthTag(Buffer.from(envelope.dekTag, "base64"));
    const dek = Buffer.concat([
      unwrap.update(Buffer.from(envelope.dek, "base64")),
      unwrap.final(),
    ]);

    // Decrypt payload.
    const decipher = createDecipheriv(ALGO, dek, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    if (envelope.aad) decipher.setAAD(Buffer.from(envelope.aad, "utf8"));
    const pt = Buffer.concat([
      decipher.update(Buffer.from(envelope.ct, "base64")),
      decipher.final(),
    ]);
    return pt.toString("utf8");
  }
}

/** Constant-time string comparison for secrets / tokens / signatures. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
