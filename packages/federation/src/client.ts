import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Errors } from "@super-mcp/core";
import { assertFederationEndpoint, assertFederationRedirect } from "./endpoint.js";
import type { DiscoveredTool, FederationConnection, FederationConnector } from "./types.js";

export const NEGOTIATED_PROTOCOL_CANDIDATES = SUPPORTED_PROTOCOL_VERSIONS;
export const OFFERED_PROTOCOL_VERSION = LATEST_PROTOCOL_VERSION;

const MAX_RESPONSE_BYTES = 65_536;

/**
 * Fetch wrapper for Streamable HTTP. Every request and redirect is SSRF-checked.
 * TLS verification is left at the platform default. Callers cannot disable it.
 */
export function guardedFetch(options: {
  readonly allowTrustedLocal: boolean;
  readonly resolver?: (hostname: string) => Promise<string[]>;
  readonly maxBytes?: number;
  readonly fetchImpl?: typeof fetch;
}): typeof fetch {
  const inner = options.fetchImpl ?? fetch;
  const wrapped: typeof fetch = async (input, init) => {
    const current = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    await assertFederationEndpoint(current.toString(), options);
    const response = await inner(current, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw Errors.blocked("Federation redirect is incomplete");
      const target = await assertFederationRedirect(current, location, options);
      return inner(target, { ...init, redirect: "manual" });
    }
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > (options.maxBytes ?? MAX_RESPONSE_BYTES)) throw Errors.validation("External MCP response is too large");
    return response;
  };
  return wrapped;
}

export async function openSdkConnection(transport: Transport, timeoutMs: number): Promise<FederationConnection> {
  const client = new Client({ name: "super-mcp-federation", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: timeoutMs, resetTimeoutOnProgress: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("protocol version is not supported")) throw Errors.protocolVersionUnsupported("External MCP protocol version is not supported");
    throw Errors.remoteError("External MCP server rejected the connection");
  }
  const listed = await client.listTools(undefined, { timeout: timeoutMs, resetTimeoutOnProgress: false });
  const version = client.getServerVersion();
  const instructions = client.getInstructions();
  return {
    negotiatedProtocolVersion: OFFERED_PROTOCOL_VERSION,
    serverName: version?.name ?? "unknown",
    serverVersion: version?.version ?? "unknown",
    ...(instructions ? { instructions } : {}),
    tools: listed.tools.map((tool) => toTool({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema,
      ...(tool.annotations ? { annotations: { ...tool.annotations } as Record<string, unknown> } : {}),
    })),
    async call(name, args, signal) {
      return client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs, signal, resetTimeoutOnProgress: false });
    },
    close: () => client.close(),
  };
}

function toTool(tool: { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }): DiscoveredTool {
  return {
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

/** Production connector. Streamable HTTP only. stdio commands are not accepted here. */
export class SdkFederationConnector implements FederationConnector {
  constructor(private readonly fetchImpl?: typeof fetch, private readonly timeoutMs = 5_000) {}

  async connect(input: {
    endpoint: string;
    credential?: string;
    signal: AbortSignal;
    allowTrustedLocal: boolean;
    resolver?: (hostname: string) => Promise<string[]>;
  }): Promise<FederationConnection> {
    const url = await assertFederationEndpoint(input.endpoint, { allowTrustedLocal: input.allowTrustedLocal, resolver: input.resolver });
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: guardedFetch({
        allowTrustedLocal: input.allowTrustedLocal,
        ...(input.resolver ? { resolver: input.resolver } : {}),
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      }),
      redirectPolicy: "same-origin",
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
      ...(input.credential ? { requestInit: { headers: { authorization: `Bearer ${input.credential}` }, signal: input.signal } } : { requestInit: { signal: input.signal } }),
    });
    return openSdkConnection(transport, this.timeoutMs);
  }

  async oauthMetadata(endpoint: string): Promise<{ issuer: string; scopes?: readonly string[] } | undefined> {
    const target = new URL("/.well-known/oauth-authorization-server", endpoint);
    try {
      const response = await guardedFetch({ allowTrustedLocal: false, ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}) })(target, { method: "GET" });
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
