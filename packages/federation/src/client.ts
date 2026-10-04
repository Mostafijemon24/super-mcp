import { assertFederationEndpoint } from "./endpoint.js";
import { MCP_SDK_VERSION, MODERN_PROTOCOL_VERSION, openMcpSession, streamableTransport } from "./mcp/adapter.js";
import type { FederationConnection, FederationConnector } from "./types.js";

export { guardedFetch } from "./endpoint.js";
export { LEGACY_PROTOCOL_VERSIONS, MCP_SDK_VERSION, MODERN_PROTOCOL_VERSION, PRIMARY_PROTOCOL_VERSION, openMcpSession } from "./mcp/adapter.js";

/** Highest protocol the federation client offers. Legacy remains available only when policy allows it. */
export const OFFERED_PROTOCOL_VERSION = MODERN_PROTOCOL_VERSION;
export const FEDERATION_SDK_VERSION = MCP_SDK_VERSION;

/** Production connector. Streamable HTTP only. stdio commands are not accepted here. */
export class SdkFederationConnector implements FederationConnector {
  constructor(private readonly fetchImpl?: typeof fetch, private readonly timeoutMs = 5_000) {}

  async connect(input: {
    endpoint: string;
    credential?: string;
    signal: AbortSignal;
    allowTrustedLocal: boolean;
    allowLegacy: boolean;
    resolver?: (hostname: string) => Promise<string[]>;
  }): Promise<FederationConnection> {
    const url = await assertFederationEndpoint(input.endpoint, { allowTrustedLocal: input.allowTrustedLocal, resolver: input.resolver });
    const transport = streamableTransport({
      endpoint: url,
      ...(input.credential ? { credential: input.credential } : {}),
      signal: input.signal,
      allowTrustedLocal: input.allowTrustedLocal,
      ...(input.resolver ? { resolver: input.resolver } : {}),
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    return openMcpSession(transport, { timeoutMs: this.timeoutMs, allowLegacy: input.allowLegacy });
  }

  async oauthMetadata(endpoint: string): Promise<{ issuer: string; scopes?: readonly string[] } | undefined> {
    const target = new URL("/.well-known/oauth-authorization-server", endpoint);
    try {
      const response = await guardedMetadataFetch(this.fetchImpl)(target, { method: "GET" });
      if (!response.ok) return undefined;
      const body = await response.json() as { issuer?: unknown; scopes_supported?: unknown };
      if (typeof body.issuer !== "string" || body.issuer.length > 200) return undefined;
      const scopes = Array.isArray(body.scopes_supported) ? body.scopes_supported.filter((item): item is string => typeof item === "string").slice(0, 20) : undefined;
      return { issuer: body.issuer, ...(scopes ? { scopes } : {}) };
    } catch (error) {
      if (error instanceof Error && "code" in error) throw error;
      return undefined;
    }
  }
}

function guardedMetadataFetch(fetchImpl?: typeof fetch): typeof fetch {
  return async (input, init) => {
    const current = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    await assertFederationEndpoint(current.toString(), { allowTrustedLocal: false });
    return (fetchImpl ?? fetch)(current, { ...init, redirect: "manual" });
  };
}
