import type { ConnectionAccount, TokenSet } from "@super-mcp/connections";

export interface CfAccount {
  readonly id: string;
  readonly name: string;
}

export interface CfZone {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
  readonly accountId?: string;
  readonly plan?: string;
  readonly nameServers?: readonly string[];
}

export interface CfDnsRecord {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly content: string;
  readonly ttl?: number;
  readonly proxied?: boolean;
}

export interface CfWorker {
  readonly id: string;
  readonly name: string;
  readonly createdOn?: string;
  readonly modifiedOn?: string;
}

export interface CfBucket {
  readonly name: string;
  readonly creationDate?: string;
  readonly location?: string;
}

export interface CfSslStatus {
  readonly zoneId: string;
  readonly mode?: string;
  readonly certificateStatuses: readonly string[];
}

export interface CloudflareStoredToken extends TokenSet {
  readonly accounts: readonly CfAccount[];
  readonly zones: readonly CfZone[];
}

export interface CloudflareAccountContext extends ConnectionAccount {
  readonly accounts: readonly CfAccount[];
  readonly zones: readonly CfZone[];
}
