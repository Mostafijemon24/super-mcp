import type { EncryptedEnvelope } from "@super-mcp/security";
import type { VaultRecord, VaultStore } from "@super-mcp/security";
import type { Database } from "./client.js";

/**
 * PostgreSQL-backed credential vault store (§69).
 *
 * Persists only encrypted envelopes in `credential_references`. It runs on the
 * OWNER connection (RLS-bypass) and is keyed by the opaque credential id.
 * Tenant isolation does NOT rely on RLS here: the `CredentialVault` enforces it
 * cryptographically (per-tenant AAD) and the stored `organization_id` is checked
 * by the vault on every reveal/rotate/destroy. This store is only reachable from
 * the credential subsystem, never from tool execution.
 */
export class PgVaultStore implements VaultStore {
  constructor(private readonly owner: Database) {}

  async put(record: VaultRecord): Promise<void> {
    await this.owner.query(
      `INSERT INTO credential_references (id, organization_id, ref, envelope, created_at, rotated_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE
         SET envelope = EXCLUDED.envelope,
             rotated_at = EXCLUDED.rotated_at`,
      [
        record.id,
        record.organizationId,
        record.ref,
        JSON.stringify(record.envelope),
        record.createdAt,
        record.rotatedAt ?? null,
      ],
    );
  }

  async get(id: string): Promise<VaultRecord | undefined> {
    const rows = await this.owner.query<{
      id: string;
      organization_id: string;
      ref: string;
      envelope: EncryptedEnvelope;
      created_at: string;
      rotated_at: string | null;
    }>(
      `SELECT id, organization_id, ref, envelope, created_at, rotated_at
         FROM credential_references WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      organizationId: row.organization_id,
      ref: row.ref,
      envelope: row.envelope,
      createdAt: row.created_at,
      ...(row.rotated_at ? { rotatedAt: row.rotated_at } : {}),
    };
  }

  async delete(id: string): Promise<void> {
    await this.owner.query("DELETE FROM credential_references WHERE id = $1", [id]);
  }
}
