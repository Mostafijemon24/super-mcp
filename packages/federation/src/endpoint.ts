import { Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";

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

export function rejectCallOverrides(input: Record<string, unknown>): void {
  for (const key of ["endpoint", "baseUrl", "host", "port", "proxy", "command", "url"]) {
    if (input[key] !== undefined) throw Errors.blocked("Federation endpoint, proxy, and command overrides are not accepted");
  }
}

/**
 * External MCP endpoints are configuration-owned. Remote endpoints must be HTTPS.
 * Loopback and private addresses are denied unless a test harness sets trusted-local.
 */
export async function assertFederationEndpoint(
  endpoint: string,
  options: { readonly allowTrustedLocal?: boolean; readonly resolver?: SafeUrlOptions["resolver"] } = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw Errors.blocked("Federation endpoint is not a URL");
  }
  if (url.protocol === "file:" || endpoint.startsWith("unix:") || endpoint.includes(".sock")) {
    throw Errors.blocked("Federation endpoint scheme is not allowed");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
  if (loopback && !options.allowTrustedLocal) throw Errors.blocked("Federation endpoint is not a public address");
  if (!options.allowTrustedLocal && url.protocol !== "https:") {
    throw Errors.blocked("Remote federation endpoints require HTTPS");
  }
  try {
    return await assertSafeUrl(url.toString(), {
      allowHttp: Boolean(options.allowTrustedLocal),
      ...(options.resolver ? { resolver: options.resolver } : {}),
    });
  } catch (error) {
    const reason = error instanceof Error && "details" in error ? (error as { details?: { reason?: string } }).details?.reason : undefined;
    if (reason === "private_ip" || reason === "loopback" || loopback) throw Errors.blocked("Federation endpoint is not a public address");
    throw Errors.blocked("Federation endpoint is not allowed");
  }
}

export async function assertFederationRedirect(current: URL, next: string, options: { readonly allowTrustedLocal?: boolean; readonly resolver?: SafeUrlOptions["resolver"] }): Promise<URL> {
  const resolved = new URL(next, current).toString();
  const target = await assertFederationEndpoint(resolved, options);
  if (target.hostname !== current.hostname) throw Errors.blocked("Federation redirect left the registered host");
  return target;
}
