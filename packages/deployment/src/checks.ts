import { Errors } from "@super-mcp/core";

const ACCEPTABLE = new Set(["success", "skipped", "neutral"]);

export interface CheckSignal {
  readonly name: string;
  readonly status: string;
  readonly conclusion?: string;
}

/**
 * Every recorded check must be completed and success, skipped, or neutral.
 * This does not invent a named required-check list. Zero checks block, because
 * a deploy cannot treat a missing check suite as success.
 */
export function assertChecksAcceptable(checks: readonly CheckSignal[]): void {
  if (checks.length === 0) {
    throw Errors.blocked("No GitHub checks are recorded for this commit");
  }
  for (const check of checks) {
    if (check.status !== "completed" || !check.conclusion || !ACCEPTABLE.has(check.conclusion)) {
      throw Errors.blocked(`GitHub check '${check.name}' is not successful`);
    }
  }
}

export function assertWorkflowAcceptable(
  run: { status: string; conclusion?: string; headSha?: string },
  commitSha: string,
): void {
  if (run.headSha !== commitSha) {
    throw Errors.conflict("Workflow run head SHA does not match the requested commit");
  }
  if (run.status !== "completed" || run.conclusion !== "success") {
    throw Errors.blocked("Workflow run did not succeed");
  }
}
