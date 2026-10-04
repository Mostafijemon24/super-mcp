import { Errors } from "@super-mcp/core";
import { rejectProviderUrl } from "@super-mcp/cloud";
import { assertKnownRegion } from "./regions.js";
import type { AwsAccountContext } from "./types.js";

export function resolveApprovedRole(account: Pick<AwsAccountContext, "roleArn">, requested?: string): string {
  if (requested && requested !== account.roleArn) {
    throw Errors.notFound("AWS role is not approved for this connection");
  }
  return account.roleArn;
}

export function resolveApprovedAccount(account: Pick<AwsAccountContext, "accountId">, requested?: string): string {
  if (requested && requested !== account.accountId) {
    throw Errors.notFound("AWS account is not available on this connection");
  }
  return account.accountId;
}

/**
 * Region is explicit, or the single approved region. Never silently rewritten
 * to us-east-1. An empty allowlist plus an explicit known region is accepted;
 * an omitted region is REQUIRES_INPUT.
 */
export function resolveRegion(allowed: readonly string[], requested?: string): string {
  if (requested) {
    assertKnownRegion(requested);
    if (allowed.length > 0 && !allowed.includes(requested)) {
      throw Errors.forbidden(`Region ${requested} is not approved for this connection`);
    }
    return requested;
  }
  if (allowed.length === 1) return allowed[0]!;
  throw Errors.requiresInput("Region is required", { allowedRegions: [...allowed] });
}

export function assertResourceToken(value: string, label: string): string {
  rejectProviderUrl(value, label);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 1024 || trimmed.includes("..") || trimmed.includes("\u0000") || /\s/u.test(trimmed)) {
    throw Errors.validation(`Invalid ${label}`);
  }
  return trimmed;
}

export interface NamedItem {
  readonly id: string;
  readonly name?: string;
}

/** Exact id, else a unique name. Multiple names → REQUIRES_INPUT. Never the first match. */
export function resolveUnique<T extends NamedItem>(items: readonly T[], query: string, label: string): T {
  const token = assertResourceToken(query, label);
  const byId = items.filter((item) => item.id === token);
  if (byId.length === 1) return byId[0]!;
  const byName = items.filter((item) => item.name === token);
  if (byName.length > 1) {
    throw Errors.requiresInput(`Multiple ${label} resources match '${token}'`, {
      candidates: byName.map((item) => item.id),
    });
  }
  if (byName.length === 1) return byName[0]!;
  throw Errors.notFound(`${label} not found`);
}
