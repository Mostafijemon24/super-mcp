import { isIP } from "node:net";
import { Errors, type AppError } from "@super-mcp/core";
import { assertSafeUrl, isBlockedIp } from "@super-mcp/security";
import type { ResolvedProfile } from "./policy.js";
import { originMatches } from "./policy.js";

const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "about:", "blob:", "chrome:", "chrome-extension:"]);

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
]);

const SENSITIVE_QUERY = /token|code|key|secret|password|session|signature|auth|credential|jwt|sid/i;

const BLOCKED_DOWNLOAD_EXT = new Set([
  "exe",
  "dll",
  "bat",
  "cmd",
  "com",
  "scr",
  "ps1",
  "sh",
  "msi",
  "app",
  "dmg",
  "jar",
  "js",
  "mjs",
  "cjs",
  "crx",
  "deb",
  "rpm",
  "html",
  "htm",
  "svg",
  "apk",
]);

const ALLOWED_DOWNLOAD_MIME = new Set([
  "text/plain",
  "text/csv",
  "application/json",
  "application/pdf",
  "image/png",
  "image/jpeg",
]);

export interface DestinationOptions {
  readonly resolver?: (hostname: string) => Promise<string[]>;
}

export function isBrowserBlockedIp(ip: string): boolean {
  if (isBlockedIp(ip)) return true;
  if (isIP(ip) !== 6) return false;
  const lower = ip.toLowerCase();
  if (lower.startsWith("ff")) return true;
  if (lower.startsWith("fec") || lower.startsWith("fed") || lower.startsWith("fee") || lower.startsWith("fef")) {
    return true;
  }
  return false;
}

function blockedHostname(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(name)) return true;
  if (name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) return true;
  if (/^\d+$/.test(name)) return true;
  return false;
}

/**
 * Every navigation, redirect, popup, iframe, and download URL passes through here.
 * Address checks use DNS resolution, not a hostname prefix.
 */
export async function assertBrowserDestination(
  input: string,
  profile: ResolvedProfile,
  options: DestinationOptions = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw Errors.browserNavigationBlocked("Navigation URL is invalid");
  }
  if (url.username || url.password) {
    throw Errors.browserNavigationBlocked("Navigation URL cannot include credentials");
  }
  const scheme = url.protocol.toLowerCase();
  if (BLOCKED_SCHEMES.has(scheme) || scheme === "javascript:") {
    throw Errors.browserNavigationBlocked("Navigation scheme is blocked");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw Errors.browserNavigationBlocked("Navigation URL has no host");
  const harnessHost = profile.internalAllowHosts.includes(host);
  if (!harnessHost && (blockedHostname(host) || (isIP(host) !== 0 && isBrowserBlockedIp(host)))) {
    throw Errors.browserSsrfBlocked("Navigation target is not a public address");
  }
  if (scheme === "http:" && !profile.allowHttp) {
    throw Errors.browserNavigationBlocked("HTTP navigation is disabled");
  }
  if (scheme !== "https:" && scheme !== "http:") {
    throw Errors.browserNavigationBlocked("Navigation scheme is blocked");
  }
  try {
    await assertSafeUrl(url.toString(), {
      allowHttp: profile.allowHttp || scheme === "http:",
      ...(options.resolver ? { resolver: options.resolver } : {}),
      ...(profile.internalAllowHosts.length > 0 ? { allowHosts: profile.internalAllowHosts } : {}),
    });
  } catch (error) {
    const reason = error instanceof Error && "details" in error ? (error as AppError).details?.reason : undefined;
    if (reason === "dns") throw Errors.browserNavigationBlocked("Navigation host did not resolve");
    throw Errors.browserSsrfBlocked("Navigation target is not a public address");
  }
  if (!profile.allowedOrigins.some((rule) => originMatches(url, rule))) {
    throw Errors.browserOriginBlocked("Origin is not allowed for this browser session");
  }
  return url;
}

export function sanitizeUrl(input: string): string {
  try {
    const url = new URL(input);
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY.test(key)) url.searchParams.set(key, "REDACTED");
    }
    return url.toString();
  } catch {
    return "[invalid-url]";
  }
}

export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/u).pop() ?? "";
  const cleaned = [...base].filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127).join("").trim();
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..") || cleaned.includes("/") || cleaned.includes("\\")) {
    throw Errors.browserDownloadBlocked("Download filename is not allowed");
  }
  if (/^[a-zA-Z]:/u.test(cleaned)) throw Errors.browserDownloadBlocked("Download filename is not allowed");
  return cleaned.slice(0, 120);
}

export function assertTransferAllowed(filename: string, mime: string, size: number, maxBytes: number, kind: "download" | "upload"): void {
  const blocked = kind === "download" ? Errors.browserDownloadBlocked : Errors.browserUploadBlocked;
  const limit = () => {
    throw Errors.browserResourceLimit(`${kind} exceeds the size limit`);
  };
  if (!Number.isFinite(size) || size < 0) throw blocked(`${kind} payload is not allowed`);
  if (size > maxBytes) limit();
  const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
  if (BLOCKED_DOWNLOAD_EXT.has(ext)) throw blocked(`${kind} type is not allowed`);
  const normalized = mime.split(";")[0]!.trim().toLowerCase();
  if (!ALLOWED_DOWNLOAD_MIME.has(normalized)) throw blocked(`${kind} type is not allowed`);
}

export function assertSafeSelector(css: string | undefined): void {
  if (!css) return;
  if (css.length > 200 || /javascript:|expression\s*\(|url\s*\(|<|>/i.test(css)) {
    throw Errors.browserActionBlocked("Selector is not allowed");
  }
}

const ALLOWED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  " ",
]);

export function assertSafeKey(key: string): void {
  if (!ALLOWED_KEYS.has(key)) throw Errors.browserActionBlocked("Key is not allowed");
}
