import { z } from "zod";
import { Errors } from "@super-mcp/core";
import type { MetaAdAccount } from "./types.js";

/**
 * Ad account resolution (§10, §11, §52).
 *
 * Normalizes accessible ad accounts and resolves a deterministic target. An ad
 * account id supplied by the AI is NEVER trusted on format alone — it is validated
 * against the connection's known accessible set. The AI must never silently pick
 * the first/newest/largest account (§11). Ambiguity → REQUIRES_INPUT; an
 * inaccessible/unknown id → NOT_FOUND (no existence leak across connections/orgs).
 */

const ACCOUNT_ID_RE = /^\d{1,20}$/u;

const AccountRowSchema = z.object({
  id: z.string().optional(),
  account_id: z.union([z.string(), z.number()]).optional(),
  name: z.string().optional(),
  currency: z.string().optional(),
  timezone_name: z.string().optional(),
  account_status: z.union([z.string(), z.number()]).optional(),
  business: z.object({ id: z.union([z.string(), z.number()]).optional() }).optional(),
});
const AccountListSchema = z.object({ data: z.array(AccountRowSchema).optional() });

function bareId(idLike: string | number | undefined, accountId: string | number | undefined): string | undefined {
  if (accountId !== undefined) {
    const s = String(accountId);
    return ACCOUNT_ID_RE.test(s) ? s : undefined;
  }
  if (idLike !== undefined) {
    const s = String(idLike).startsWith("act_") ? String(idLike).slice(4) : String(idLike);
    return ACCOUNT_ID_RE.test(s) ? s : undefined;
  }
  return undefined;
}

export function parseAdAccounts(
  data: unknown,
  connectionId: string,
  businessId?: string,
): MetaAdAccount[] {
  const envelope = Array.isArray(data) ? { data } : data;
  const parsed = AccountListSchema.safeParse(envelope);
  if (!parsed.success) return [];
  const out: MetaAdAccount[] = [];
  for (const row of parsed.data.data ?? []) {
    const id = bareId(row.id, row.account_id);
    if (!id) continue;
    const statusNum =
      row.account_status !== undefined && Number.isFinite(Number(row.account_status))
        ? Number(row.account_status)
        : undefined;
    out.push({
      id,
      actId: `act_${id}`,
      name: row.name ?? `Ad Account ${id}`,
      currency: row.currency ?? "USD",
      ...(row.timezone_name ? { timezoneName: row.timezone_name } : {}),
      ...(statusNum !== undefined ? { accountStatus: statusNum } : {}),
      ...(row.business?.id !== undefined ? { businessId: String(row.business.id) } : businessId ? { businessId } : {}),
      connectionId,
    });
  }
  return out;
}

/** Normalize any `act_123` / `123` form to the bare numeric id. */
export function normalizeAccountId(idLike: string): string {
  const s = idLike.startsWith("act_") ? idLike.slice(4) : idLike;
  if (!ACCOUNT_ID_RE.test(s)) throw Errors.validation(`Malformed ad account id '${idLike}'`);
  return s;
}

export const MetaAdAccountResolver = {
  findAccessible(accounts: readonly MetaAdAccount[], idLike: string): MetaAdAccount | undefined {
    const id = idLike.startsWith("act_") ? idLike.slice(4) : idLike;
    return accounts.find((a) => a.id === id);
  },

  /**
   * Deterministically resolve a target ad account (§10, §11). Never silently picks:
   *  - explicit id → validated against the accessible set (NOT_FOUND if not)
   *  - exactly one accessible account → that account
   *  - multiple → REQUIRES_INPUT with concrete candidates
   *  - none → NOT_FOUND
   */
  resolveTarget(accounts: readonly MetaAdAccount[], requestedId?: string): MetaAdAccount {
    if (requestedId) {
      const id = requestedId.startsWith("act_") ? requestedId.slice(4) : requestedId;
      if (!ACCOUNT_ID_RE.test(id)) {
        throw Errors.validation(`Malformed ad account id '${requestedId}'`);
      }
      const acct = MetaAdAccountResolver.findAccessible(accounts, id);
      if (!acct) {
        throw Errors.notFound(`Ad account '${requestedId}' is not accessible to this connection`);
      }
      return acct;
    }
    if (accounts.length === 0) throw Errors.notFound("No accessible Meta ad accounts");
    if (accounts.length === 1) return accounts[0]!;
    throw Errors.requiresInput("Multiple Meta ad accounts are available; specify adAccountId", {
      adAccounts: accounts.map((a) => ({
        adAccountId: a.id,
        actId: a.actId,
        name: a.name,
        currency: a.currency,
      })),
    });
  },
};
