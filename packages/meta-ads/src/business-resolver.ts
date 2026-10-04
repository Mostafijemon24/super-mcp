import { z } from "zod";
import { Errors } from "@super-mcp/core";
import type { MetaBusiness } from "./types.js";

/**
 * Business Portfolio resolution (§9).
 *
 * Discovers and normalizes the businesses a connection can access. A business id
 * supplied by the AI is NEVER trusted on format alone — it is validated against
 * the connection's known accessible set. Ambiguity → REQUIRES_INPUT; an
 * inaccessible/unknown id → NOT_FOUND (never leaking existence under another
 * connection/tenant). The first business is NEVER silently selected.
 */

const NODE_ID_RE = /^\d{1,25}$/u;

const BusinessRowSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  name: z.string().optional(),
  verification_status: z.string().optional(),
});
const BusinessListSchema = z.object({
  data: z.array(BusinessRowSchema).optional(),
});

export function parseBusinesses(data: unknown, connectionId: string): MetaBusiness[] {
  // Accept either a raw { data: [...] } envelope or a bare array.
  const envelope = Array.isArray(data) ? { data } : data;
  const parsed = BusinessListSchema.safeParse(envelope);
  if (!parsed.success) return [];
  const out: MetaBusiness[] = [];
  for (const row of parsed.data.data ?? []) {
    if (row.id === undefined) continue;
    const id = String(row.id);
    if (!NODE_ID_RE.test(id)) continue;
    out.push({
      id,
      name: row.name ?? `Business ${id}`,
      connectionId,
      ...(row.verification_status ? { verificationStatus: row.verification_status } : {}),
    });
  }
  return out;
}

export const MetaBusinessResolver = {
  findAccessible(businesses: readonly MetaBusiness[], businessId: string): MetaBusiness | undefined {
    return businesses.find((b) => b.id === businessId);
  },

  /**
   * Deterministically resolve a target business (§9): explicit id → validated;
   * exactly one → that one; multiple → REQUIRES_INPUT; none → NOT_FOUND.
   */
  resolve(businesses: readonly MetaBusiness[], requestedId?: string): MetaBusiness {
    if (requestedId) {
      if (!NODE_ID_RE.test(requestedId)) {
        throw Errors.validation(`Malformed business id '${requestedId}'`);
      }
      const b = MetaBusinessResolver.findAccessible(businesses, requestedId);
      if (!b) throw Errors.notFound(`Business '${requestedId}' is not accessible to this connection`);
      return b;
    }
    if (businesses.length === 0) throw Errors.notFound("No accessible Meta businesses");
    if (businesses.length === 1) return businesses[0]!;
    throw Errors.requiresInput("Multiple Meta businesses are available; specify businessId", {
      businesses: businesses.map((b) => ({ businessId: b.id, name: b.name })),
    });
  },
};
