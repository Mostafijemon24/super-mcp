import type { ExecutionState } from "./types.js";

/** Explicit execution transitions. Terminal states have nowhere to go. */
export const EXECUTION_TRANSITIONS: Record<ExecutionState, readonly ExecutionState[]> = {
  QUEUED: ["CLAIMED", "CANCELED", "EXPIRED"],
  CLAIMED: ["RUNNING", "VERIFYING", "FAILED", "CANCELED", "EXPIRED", "QUEUED", "WAITING"],
  RUNNING: ["VERIFYING", "FAILED", "UNKNOWN", "RETRY_WAIT", "CANCELED", "RECOVERY_REQUIRED"],
  WAITING: ["CLAIMED", "CANCELED", "EXPIRED", "QUEUED"],
  VERIFYING: ["COMPLETED", "FAILED", "RECOVERY_REQUIRED", "UNKNOWN"],
  COMPLETED: [],
  FAILED: ["RETRY_WAIT", "DEAD_LETTER", "RECOVERY_REQUIRED"],
  RETRY_WAIT: ["CLAIMED", "DEAD_LETTER", "CANCELED"],
  UNKNOWN: ["RECOVERY_REQUIRED", "CANCELED"],
  CANCELED: [],
  EXPIRED: ["QUEUED"],
  RECOVERY_REQUIRED: ["CANCELED", "QUEUED"],
  DEAD_LETTER: ["QUEUED", "CANCELED"],
};

export function canTransition(from: ExecutionState, to: ExecutionState): boolean {
  return EXECUTION_TRANSITIONS[from].includes(to);
}

const TERMINAL = new Set<ExecutionState>(["COMPLETED", "CANCELED", "EXPIRED"]);

export function isTerminal(state: ExecutionState): boolean {
  return TERMINAL.has(state);
}

export function isActive(state: ExecutionState): boolean {
  return !TERMINAL.has(state) && state !== "DEAD_LETTER" && state !== "FAILED";
}
