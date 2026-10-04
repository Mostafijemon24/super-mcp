import {
  Client,
  SdkError,
  SUPPORTED_PROTOCOL_VERSIONS,
  StreamableHTTPClientTransport,
  type Transport,
} from "@modelcontextprotocol/client";
import { Errors } from "@super-mcp/core";
import { guardedFetch } from "../endpoint.js";
import type { DiscoveredTool, FederationConnection, ProtocolEra } from "../types.js";

/** Pinned `@modelcontextprotocol/client` release. Federation does not float this. */
export const MCP_SDK_VERSION = "2.3.0";
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const LEGACY_PROTOCOL_VERSIONS = SUPPORTED_PROTOCOL_VERSIONS;
export const PRIMARY_PROTOCOL_VERSION = MODERN_PROTOCOL_VERSION;

const CLIENT_INFO = { name: "super-mcp-federation", version: "1.0.0" };

export function eraFor(version: string): ProtocolEra | undefined {
  if (version === MODERN_PROTOCOL_VERSION) return "MODERN";
  if ((LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(version)) return "LEGACY";
  return undefined;
}

export function acceptProtocol(version: string, era: ProtocolEra, allowLegacy: boolean): boolean {
  if (version === MODERN_PROTOCOL_VERSION) return era === "MODERN";
  return allowLegacy && era === "LEGACY" && eraFor(version) === "LEGACY";
}

/**
 * SDK session. Business rules stay outside this file.
 * `allowLegacy: false` pins 2026-07-28 and does not fall back.
 */
export async function openMcpSession(transport: Transport, options: {
  readonly timeoutMs: number;
  readonly allowLegacy: boolean;
}): Promise<FederationConnection> {
  const supported = options.allowLegacy
    ? [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS]
    : [MODERN_PROTOCOL_VERSION];
  const client = new Client(CLIENT_INFO, {
    supportedProtocolVersions: supported,
    versionNegotiation: options.allowLegacy
      ? { mode: "auto", probe: { timeoutMs: options.timeoutMs, maxRetries: 0 } }
      : { mode: { pin: MODERN_PROTOCOL_VERSION }, probe: { timeoutMs: options.timeoutMs, maxRetries: 0 } },
  });
  try {
    await client.connect(transport);
  } catch (error) {
    if (negotiationFailed(error)) throw Errors.protocolVersionUnsupported("External MCP protocol version is not supported");
    if (timedOut(error)) throw Errors.mcpTimeout();
    throw Errors.mcpConnectionError();
  }
  const rawEra = client.getProtocolEra();
  const version = client.getNegotiatedProtocolVersion() ?? (rawEra === "modern" ? MODERN_PROTOCOL_VERSION : undefined);
  const era: ProtocolEra | undefined = rawEra === "modern" ? "MODERN" : rawEra === "legacy" ? "LEGACY" : undefined;
  if (!version || !era || !acceptProtocol(version, era, options.allowLegacy)) {
    await client.close().catch(() => undefined);
    throw Errors.protocolVersionUnsupported("External MCP protocol version is not supported");
  }
  let listed;
  try {
    listed = await client.listTools(undefined, { timeout: options.timeoutMs, resetTimeoutOnProgress: false });
  } catch {
    await client.close().catch(() => undefined);
    throw Errors.mcpServerError();
  }
  const server = client.getServerVersion();
  const instructions = client.getInstructions();
  const negotiatedAt = new Date().toISOString();
  return {
    negotiatedProtocolVersion: version,
    protocolEra: era,
    sdkVersion: MCP_SDK_VERSION,
    transport: "streamable-http",
    negotiatedAt,
    serverName: server?.name ?? "unknown",
    serverVersion: server?.version ?? "unknown",
    ...(instructions ? { instructions } : {}),
    tools: listed.tools.map((tool) => toTool(tool)),
    async call(name, args, signal) {
      try {
        return await client.callTool({ name, arguments: args }, { timeout: options.timeoutMs, signal, resetTimeoutOnProgress: false });
      } catch (error) {
        if (timedOut(error) || signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        if (outputRejected(error)) throw Errors.mcpOutputInvalid();
        throw Errors.mcpServerError();
      }
    },
    close: () => client.close(),
  };
}

export function streamableTransport(input: {
  readonly endpoint: URL;
  readonly credential?: string;
  readonly signal: AbortSignal;
  readonly allowTrustedLocal: boolean;
  readonly resolver?: (hostname: string) => Promise<string[]>;
  readonly fetchImpl?: typeof fetch;
}): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(input.endpoint, {
    fetch: guardedFetch({
      allowTrustedLocal: input.allowTrustedLocal,
      ...(input.resolver ? { resolver: input.resolver } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    }),
    redirectPolicy: "same-origin",
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
    ...(input.credential
      ? { authProvider: { token: async () => input.credential ?? "" }, requestInit: { signal: input.signal } }
      : { requestInit: { signal: input.signal } }),
  });
}

function toTool(tool: { name: string; description?: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; annotations?: object }): DiscoveredTool {
  return {
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: { ...tool.annotations } as Record<string, unknown> } : {}),
  };
}

function negotiationFailed(error: unknown): boolean {
  if (error instanceof SdkError && String(error.code).includes("NEGOTIATION")) return true;
  const message = error instanceof Error ? error.message : "";
  return message.includes("Version negotiation") || message.includes("protocol version is not supported");
}

function timedOut(error: unknown): boolean {
  if (error instanceof SdkError && String(error.code).includes("Timeout")) return true;
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function outputRejected(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return message.toLowerCase().includes("output schema") || message.toLowerCase().includes("structured content");
}
