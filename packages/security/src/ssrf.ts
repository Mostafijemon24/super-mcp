import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AppError } from "@super-mcp/core";

/**
 * SSRF protection (§18, §122).
 *
 * Validates that an outbound URL is safe to fetch server-side: correct scheme,
 * public (non-private, non-loopback, non-link-local, non-metadata) destination.
 * Used before any connector communication. There is deliberately NO generic
 * `fetch(url)` capability anywhere in the platform.
 */
export interface SafeUrlOptions {
  /** Allow plain http (dev/integration only). Defaults to false (https required). */
  readonly allowHttp?: boolean;
  /** Injectable DNS resolver (for tests). Returns resolved IP addresses. */
  readonly resolver?: (hostname: string) => Promise<string[]>;
  /** Optional allowlist of exact hostnames that skip DNS checks (e.g. test host). */
  readonly allowHosts?: readonly string[];
}

function ipToParts(ip: string): number[] | undefined {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return parts;
  }
  return undefined;
}

/** True for IPv4/IPv6 addresses that must never be reached from the server. */
export function isBlockedIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ipToParts(ip);
    if (!p) return true;
    const [a, b] = p as [number, number, number, number];
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // private
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0) return true; // 192.0.0.0/24 + 192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast + reserved
    return false;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb"))
      return true; // link-local fe80::/10
    // IPv4-mapped ::ffff:a.b.c.d
    const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIp(mapped[1]!);
    return false;
  }
  return true; // not a valid IP literal → treat as blocked when checked directly
}

export async function assertSafeUrl(input: string, options: SafeUrlOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new AppError("VALIDATION", `Invalid URL: ${input}`);
  }

  const scheme = url.protocol.toLowerCase();
  const allowed = options.allowHttp ? ["https:", "http:"] : ["https:"];
  if (!allowed.includes(scheme)) {
    throw new AppError("VALIDATION", `Blocked URL scheme '${scheme}' (allowed: ${allowed.join(", ")})`, {
      details: { reason: "scheme" },
    });
  }

  const host = url.hostname;
  if (!host) throw new AppError("VALIDATION", "URL has no host");

  if (options.allowHosts?.includes(host)) return url;

  // Literal IP in the URL — check directly (defeats DNS-rebinding on literals).
  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new AppError("VALIDATION", `Blocked non-public address: ${host}`, {
        details: { reason: "private_ip" },
      });
    }
    return url;
  }

  if (host.toLowerCase() === "localhost") {
    throw new AppError("VALIDATION", "Blocked host: localhost", { details: { reason: "loopback" } });
  }

  // Resolve DNS and ensure every resolved address is public.
  const resolver =
    options.resolver ??
    (async (h: string) => (await lookup(h, { all: true })).map((a) => a.address));
  let addresses: string[];
  try {
    addresses = await resolver(host);
  } catch {
    throw new AppError("VALIDATION", `DNS resolution failed for host: ${host}`, {
      details: { reason: "dns" },
    });
  }
  if (addresses.length === 0) {
    throw new AppError("VALIDATION", `No addresses resolved for host: ${host}`);
  }
  for (const addr of addresses) {
    if (isBlockedIp(addr)) {
      throw new AppError("VALIDATION", `Host ${host} resolves to a blocked address (${addr})`, {
        details: { reason: "private_ip" },
      });
    }
  }
  return url;
}
