import { createHash } from "node:crypto";
import type { AuditRecord } from "./types.js";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function idempotencyKey(parts: readonly string[]): string {
  return sha256(parts.join("\n"));
}

export function auditHash(prev: string, row: Omit<AuditRecord, "prevHash" | "rowHash">): string {
  return sha256(
    [
      prev,
      row.organizationId,
      row.executionId ?? "",
      row.planId ?? "",
      row.actorId,
      row.provider ?? "",
      row.capabilityId ?? "",
      row.action,
      row.outcome,
      row.createdAt,
    ].join("|"),
  );
}

export const AUDIT_GENESIS = "genesis";
