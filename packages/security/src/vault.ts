import { prefixedId } from "@super-mcp/core";
import { EnvelopeCipher, type EncryptedEnvelope } from "./envelope.js";

/**
 * CredentialVault (§69).
 *
 * Stores only *encrypted* envelopes. Plaintext secrets exist transiently in
 * memory during encrypt/decrypt and are never persisted, logged, or returned
 * except via the explicit `reveal` method used by provider adapters.
 */
export interface VaultRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly ref: string;
  readonly envelope: EncryptedEnvelope;
  readonly createdAt: string;
  readonly rotatedAt?: string;
}

/** Persistence boundary — backed by Postgres in later phases. */
export interface VaultStore {
  put(record: VaultRecord): Promise<void>;
  get(id: string): Promise<VaultRecord | undefined>;
  delete(id: string): Promise<void>;
}

export class InMemoryVaultStore implements VaultStore {
  private readonly records = new Map<string, VaultRecord>();
  async put(record: VaultRecord): Promise<void> {
    this.records.set(record.id, record);
  }
  async get(id: string): Promise<VaultRecord | undefined> {
    return this.records.get(id);
  }
  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }
}

export class CredentialVault {
  constructor(
    private readonly cipher: EnvelopeCipher,
    private readonly store: VaultStore,
  ) {}

  /** Encrypt and store a secret; returns the opaque record id. */
  async store_(input: {
    organizationId: string;
    ref: string;
    secret: string;
  }): Promise<string> {
    const id = prefixedId("cred");
    // Bind ciphertext to tenant + ref via AAD so a record cannot be replayed
    // under a different organization.
    const aad = `${input.organizationId}:${input.ref}`;
    const envelope = this.cipher.encrypt(input.secret, aad);
    await this.store.put({
      id,
      organizationId: input.organizationId,
      ref: input.ref,
      envelope,
      createdAt: new Date().toISOString(),
    });
    return id;
  }

  /** Decrypt a secret for use by a provider adapter. */
  async reveal(id: string, organizationId: string): Promise<string | undefined> {
    const record = await this.store.get(id);
    if (!record) return undefined;
    if (record.organizationId !== organizationId) return undefined; // tenant isolation
    const aad = `${record.organizationId}:${record.ref}`;
    return this.cipher.decrypt(record.envelope, aad);
  }

  /** Rotate the stored secret's envelope (re-wrap under current KEK / new value). */
  async rotate(id: string, organizationId: string, newSecret: string): Promise<boolean> {
    const record = await this.store.get(id);
    if (!record || record.organizationId !== organizationId) return false;
    const aad = `${record.organizationId}:${record.ref}`;
    const envelope = this.cipher.encrypt(newSecret, aad);
    await this.store.put({ ...record, envelope, rotatedAt: new Date().toISOString() });
    return true;
  }

  async destroy(id: string, organizationId: string): Promise<boolean> {
    const record = await this.store.get(id);
    if (!record || record.organizationId !== organizationId) return false;
    await this.store.delete(id);
    return true;
  }
}
