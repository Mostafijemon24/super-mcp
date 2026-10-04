import { Errors } from "@super-mcp/core";
import { rejectProviderUrl } from "@super-mcp/cloud";
import type { CfAccount, CfZone } from "./types.js";

export function resolveAccount(accounts: readonly CfAccount[], requested?: string): CfAccount {
  if (requested) {
    rejectProviderUrl(requested, "account");
    const found = accounts.find((account) => account.id === requested);
    if (!found) throw Errors.notFound("Cloudflare account is not available on this connection");
    return found;
  }
  if (accounts.length === 1) return accounts[0]!;
  throw Errors.requiresInput("Cloudflare account is required", { accountIds: accounts.map((account) => account.id) });
}

export function resolveZone(zones: readonly CfZone[], query: string): CfZone {
  rejectProviderUrl(query, "zone");
  const token = query.trim().replace(/\.$/u, "");
  const byId = zones.filter((zone) => zone.id === token);
  if (byId.length === 1) return byId[0]!;
  const byName = zones.filter((zone) => zone.name === token);
  if (byName.length > 1) {
    throw Errors.requiresInput(`Multiple Cloudflare zones match '${token}'`, {
      candidates: byName.map((zone) => zone.id),
    });
  }
  if (byName.length === 1) return byName[0]!;
  throw Errors.notFound("Cloudflare zone not found");
}
