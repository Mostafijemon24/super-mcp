export interface ApprovalLive {
  hash: string;
  expiresAt: number;
  state: "APPROVED" | "REVOKED";
}

export interface OrgQuota {
  concurrent?: number;
  queued?: number;
  planner?: number;
  mcp?: number;
  media?: number;
  deployment?: number;
  storage?: number;
  cost?: number;
}

/** Mutable control-plane facts re-read immediately before a mutation. */
export class LiveWorld {
  readonly permissions = new Map<string, Set<string>>();
  readonly deniedCapabilities = new Set<string>();
  readonly approvals = new Map<string, ApprovalLive>();
  readonly planHashes = new Map<string, string>();
  readonly capabilityHashes = new Map<string, string>();
  readonly targets = new Map<string, string>();
  readonly connections = new Map<string, { state: "ACTIVE" | "REVOKED" }>();
  orgQuota: OrgQuota = {};
  storageUnits = 0;
}
