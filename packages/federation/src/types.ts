export const FEDERATION_SOURCE = "EXTERNAL_MCP" as const;
export const PROTOCOL_ERAS = ["MODERN", "LEGACY"] as const;
export type ProtocolEra = (typeof PROTOCOL_ERAS)[number];

export const TRUST_LEVELS = ["UNTRUSTED", "REVIEWED", "TRUSTED"] as const;
export type TrustLevel = (typeof TRUST_LEVELS)[number];

export const SERVER_STATES = [
  "DISCONNECTED",
  "CONNECTING",
  "CONNECTED",
  "AUTH_REQUIRED",
  "DEGRADED",
  "BLOCKED",
  "DISABLED",
] as const;
export type ServerState = (typeof SERVER_STATES)[number];

export const TOOL_STATES = ["DISCOVERED", "REVIEW_REQUIRED", "ENABLED", "DISABLED", "BLOCKED", "STALE"] as const;
export type ToolState = (typeof TOOL_STATES)[number];

export type FederationRisk = "LOW" | "MEDIUM" | "HIGH" | "BLOCKED" | "REVIEW_REQUIRED";

export interface FederationServerRecord {
  id: string;
  organizationId: string;
  displayName: string;
  endpoint: string;
  transport: "streamable-http";
  negotiatedProtocolVersion?: string;
  protocolEra?: ProtocolEra;
  sdkVersion?: string;
  negotiatedAt?: string;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  fingerprint: string;
  trustLevel: TrustLevel;
  status: ServerState;
  enabled: boolean;
  trustedIssuer?: string;
  grantedScopes: readonly string[];
  requiredScopes: readonly string[];
  credentialRef?: string;
  authRequired?: boolean;
  credentialExpired?: boolean;
  circuit: "CLOSED" | "OPEN" | "HALF_OPEN";
  failureCount: number;
  circuitOpenedAt?: string;
  createdAt: string;
  updatedAt: string;
  lastDiscoveredAt?: string;
}

export interface FederationToolRecord {
  id: string;
  organizationId: string;
  serverId: string;
  externalName: string;
  registryId: string;
  description: string;
  descriptionHash: string;
  schemaHash: string;
  schema: Record<string, unknown>;
  risk: FederationRisk;
  mutation: boolean;
  status: ToolState;
  enabled: boolean;
  annotations: Record<string, unknown>;
  source: typeof FEDERATION_SOURCE;
  discoveredAt: string;
  updatedAt: string;
}

export interface FederationApproval {
  readonly approved?: boolean;
  readonly approvalId?: string;
  readonly organizationId?: string;
  readonly federationServerId?: string;
  readonly externalToolId?: string;
  readonly schemaHash?: string;
  readonly inputHash?: string;
  readonly risk?: string;
  readonly policyVersion?: string;
}

export interface DiscoveredTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: Record<string, unknown>;
}

export interface FederationConnection {
  readonly negotiatedProtocolVersion: string;
  readonly protocolEra: ProtocolEra;
  readonly sdkVersion: string;
  readonly transport: "streamable-http";
  readonly negotiatedAt: string;
  readonly serverName: string;
  readonly serverVersion: string;
  readonly instructions?: string;
  readonly tools: readonly DiscoveredTool[];
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}

export interface FederationConnector {
  connect(input: {
    readonly endpoint: string;
    readonly credential?: string;
    readonly signal: AbortSignal;
    readonly allowTrustedLocal: boolean;
    readonly allowLegacy: boolean;
    readonly resolver?: (hostname: string) => Promise<string[]>;
  }): Promise<FederationConnection>;
  oauthMetadata?(endpoint: string): Promise<{ readonly issuer: string; readonly scopes?: readonly string[] } | undefined>;
}

export interface FederationTask {
  readonly id: string;
  readonly organizationId: string;
  readonly serverId: string;
  readonly externalToolId: string;
  readonly remoteTaskId: string;
}
