import { Errors } from "@super-mcp/core";

/**
 * Server-owned browser policy. Tool callers cannot submit a policy document,
 * a Chromium flag, a proxy, or a persistent profile path.
 */

export const BROWSER_ACTIONS = [
  "navigate",
  "back",
  "forward",
  "reload",
  "inspect",
  "click",
  "fill",
  "select",
  "check",
  "uncheck",
  "press",
  "screenshot",
  "wait",
  "verify",
  "observe",
  "download",
  "upload",
] as const;

export type BrowserActionName = (typeof BROWSER_ACTIONS)[number];

export interface BrowserLimits {
  readonly maxSessionSeconds: number;
  readonly maxIdleSeconds: number;
  readonly maxPages: number;
  readonly maxActions: number;
  readonly maxNavigationDepth: number;
  readonly maxRedirects: number;
  readonly maxDownloads: number;
  readonly maxUploadBytes: number;
  readonly maxArtifactBytes: number;
  readonly maxScreenshotBytes: number;
  readonly maxTextChars: number;
  readonly maxElements: number;
  readonly navigationTimeoutMs: number;
  readonly actionTimeoutMs: number;
  readonly maxSessionsPerTenant: number;
  readonly maxSessionsPerActor: number;
  readonly maxSessionsGlobal: number;
}

export const DEFAULT_LIMITS: BrowserLimits = {
  maxSessionSeconds: 900,
  maxIdleSeconds: 120,
  maxPages: 3,
  maxActions: 50,
  maxNavigationDepth: 20,
  maxRedirects: 5,
  maxDownloads: 2,
  maxUploadBytes: 1_000_000,
  maxArtifactBytes: 2_000_000,
  maxScreenshotBytes: 1_500_000,
  maxTextChars: 4_000,
  maxElements: 20,
  navigationTimeoutMs: 15_000,
  actionTimeoutMs: 10_000,
  maxSessionsPerTenant: 3,
  maxSessionsPerActor: 2,
  maxSessionsGlobal: 8,
};

/** Hard ceiling. A server profile can tighten limits. It cannot turn them off. */
const CEILING: BrowserLimits = {
  maxSessionSeconds: 3600,
  maxIdleSeconds: 600,
  maxPages: 8,
  maxActions: 200,
  maxNavigationDepth: 40,
  maxRedirects: 8,
  maxDownloads: 5,
  maxUploadBytes: 5_000_000,
  maxArtifactBytes: 5_000_000,
  maxScreenshotBytes: 2_000_000,
  maxTextChars: 8_000,
  maxElements: 50,
  navigationTimeoutMs: 30_000,
  actionTimeoutMs: 20_000,
  maxSessionsPerTenant: 10,
  maxSessionsPerActor: 5,
  maxSessionsGlobal: 20,
};

const FLOOR: BrowserLimits = {
  maxSessionSeconds: 30,
  maxIdleSeconds: 10,
  maxPages: 1,
  maxActions: 1,
  maxNavigationDepth: 1,
  maxRedirects: 1,
  maxDownloads: 0,
  maxUploadBytes: 1,
  maxArtifactBytes: 1,
  maxScreenshotBytes: 1,
  maxTextChars: 200,
  maxElements: 1,
  navigationTimeoutMs: 1_000,
  actionTimeoutMs: 1_000,
  maxSessionsPerTenant: 1,
  maxSessionsPerActor: 1,
  maxSessionsGlobal: 1,
};

const DEFAULT_ACTIONS: readonly BrowserActionName[] = [
  "navigate",
  "back",
  "forward",
  "reload",
  "inspect",
  "click",
  "fill",
  "select",
  "check",
  "uncheck",
  "press",
  "screenshot",
  "wait",
  "verify",
  "observe",
];

const PUBLIC_SUFFIXES = new Set([
  "com",
  "net",
  "org",
  "io",
  "co",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "co.jp",
  "com.br",
  "com.cn",
]);

export interface OriginRule {
  readonly scheme: "http" | "https";
  readonly hostname: string;
  readonly wildcard: boolean;
  readonly port?: number;
}

export interface BrowserProfileInput {
  readonly id: string;
  readonly allowedOrigins: readonly string[];
  readonly allowedActions?: readonly BrowserActionName[];
  readonly limits?: Partial<BrowserLimits>;
  readonly allowDownloads?: boolean;
  readonly allowUploads?: boolean;
  readonly allowPopups?: boolean;
  readonly allowHttp?: boolean;
  readonly requireApprovalFor?: readonly string[];
  /**
   * Harness-only hostnames that skip DNS checks. The gateway never sets this.
   * Tool input cannot supply it.
   */
  readonly internalAllowHosts?: readonly string[];
}

export interface ResolvedProfile {
  readonly id: string;
  readonly allowedOrigins: readonly OriginRule[];
  readonly allowedActions: ReadonlySet<BrowserActionName>;
  readonly limits: BrowserLimits;
  readonly allowDownloads: boolean;
  readonly allowUploads: boolean;
  readonly allowPopups: boolean;
  readonly allowHttp: boolean;
  readonly requireApprovalFor: ReadonlySet<string>;
  readonly internalAllowHosts: readonly string[];
  readonly originSummary: readonly string[];
}

function clampLimit<K extends keyof BrowserLimits>(key: K, value: number | undefined): number {
  const fallback = DEFAULT_LIMITS[key];
  const raw = value === undefined || !Number.isFinite(value) ? fallback : value;
  return Math.min(CEILING[key], Math.max(FLOOR[key], raw));
}

export function resolveLimits(partial?: Partial<BrowserLimits>): BrowserLimits {
  const keys = Object.keys(DEFAULT_LIMITS) as (keyof BrowserLimits)[];
  const out = {} as Record<keyof BrowserLimits, number>;
  for (const key of keys) out[key] = clampLimit(key, partial?.[key]);
  return out;
}

export function parseOriginRule(raw: string): OriginRule {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("*") && !trimmed.includes("://") && !trimmed.startsWith("*.")) {
    throw Errors.browserPolicyBlocked("Origin rule is not a normalized origin");
  }
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme.endsWith("/") ? withScheme : `${withScheme}/`);
  } catch {
    throw Errors.browserPolicyBlocked("Origin rule is not a valid origin");
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw Errors.browserPolicyBlocked("Origin rules cannot include credentials, paths, or queries");
  }
  const scheme = url.protocol === "https:" ? "https" : url.protocol === "http:" ? "http" : undefined;
  if (!scheme) throw Errors.browserPolicyBlocked("Origin rules must use http or https");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const wildcard = host.startsWith("*.");
  const hostname = wildcard ? host.slice(2) : host;
  if (!hostname || hostname.includes("*") || hostname.includes("..")) {
    throw Errors.browserPolicyBlocked("Origin hostname is not allowed");
  }
  if (wildcard) assertWildcard(hostname);
  const port = url.port ? Number(url.port) : undefined;
  return { scheme, hostname, wildcard, ...(port ? { port } : {}) };
}

function assertWildcard(hostname: string): void {
  const labels = hostname.split(".");
  if (labels.length < 2) {
    throw Errors.browserPolicyBlocked("Wildcard origins must include a registrable domain");
  }
  if (PUBLIC_SUFFIXES.has(hostname)) {
    throw Errors.browserPolicyBlocked("Public-suffix wildcards are not allowed");
  }
  if (labels.some((label) => label.length === 0)) {
    throw Errors.browserPolicyBlocked("Origin hostname is not allowed");
  }
}

export function originMatches(url: URL, rule: OriginRule): boolean {
  if ((url.protocol === "https:" ? "https" : "http") !== rule.scheme) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const explicit = url.port ? Number(url.port) : undefined;
  const defaultPort = rule.scheme === "https" ? 443 : 80;
  const urlPort = explicit && explicit !== defaultPort ? explicit : undefined;
  if ((rule.port ?? undefined) !== urlPort) return false;
  if (!rule.wildcard) return host === rule.hostname;
  if (host === rule.hostname || !host.endsWith(`.${rule.hostname}`)) return false;
  const prefix = host.slice(0, host.length - rule.hostname.length - 1);
  return prefix.length > 0 && !prefix.includes(".");
}

export function resolveProfile(input: BrowserProfileInput): ResolvedProfile {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(input.id)) {
    throw Errors.browserPolicyBlocked("Browser profile id is not allowed");
  }
  if (input.allowedOrigins.length === 0) {
    throw Errors.browserPolicyBlocked("A browser profile needs at least one allowed origin");
  }
  const allowedOrigins = input.allowedOrigins.map(parseOriginRule);
  if (!input.allowHttp && allowedOrigins.some((rule) => rule.scheme === "http")) {
    throw Errors.browserPolicyBlocked("HTTP origins require an explicit server policy");
  }
  const actions = new Set<BrowserActionName>(input.allowedActions ?? DEFAULT_ACTIONS);
  if (input.allowDownloads) actions.add("download");
  if (input.allowUploads) actions.add("upload");
  for (const action of actions) {
    if (!BROWSER_ACTIONS.includes(action)) {
      throw Errors.browserPolicyBlocked("Browser profile contains an unknown action");
    }
  }
  return {
    id: input.id,
    allowedOrigins,
    allowedActions: actions,
    limits: resolveLimits(input.limits),
    allowDownloads: input.allowDownloads === true,
    allowUploads: input.allowUploads === true,
    allowPopups: input.allowPopups === true,
    allowHttp: input.allowHttp === true,
    requireApprovalFor: new Set(input.requireApprovalFor ?? ["submit", "upload"]),
    internalAllowHosts: input.internalAllowHosts ?? [],
    originSummary: input.allowedOrigins.map((origin) => origin.trim()),
  };
}

export interface EnvSource {
  readonly [key: string]: string | undefined;
}

function flag(source: EnvSource, key: string): boolean {
  return source[key] === "true";
}

function limitOverride(source: EnvSource, key: string): number | undefined {
  const raw = source[key];
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Builds the process profile from server environment. Caller tool input is ignored.
 */
export function profileFromEnv(source: EnvSource): BrowserProfileInput | undefined {
  const raw = source.BROWSER_ALLOWED_ORIGINS?.trim();
  if (!raw) return undefined;
  const allowHttp = flag(source, "BROWSER_ALLOW_HTTP");
  const allowDownloads = flag(source, "BROWSER_ALLOW_DOWNLOADS");
  const allowUploads = flag(source, "BROWSER_ALLOW_UPLOADS");
  return {
    id: source.BROWSER_PROFILE_ID?.trim() || "server",
    allowedOrigins: raw.split(",").map((part) => part.trim()).filter(Boolean),
    allowHttp,
    allowDownloads,
    allowUploads,
    allowPopups: flag(source, "BROWSER_ALLOW_POPUPS"),
    limits: resolveLimits({
      maxActions: limitOverride(source, "BROWSER_MAX_ACTIONS"),
      maxPages: limitOverride(source, "BROWSER_MAX_PAGES"),
      maxSessionSeconds: limitOverride(source, "BROWSER_MAX_SESSION_SECONDS"),
      maxIdleSeconds: limitOverride(source, "BROWSER_MAX_IDLE_SECONDS"),
    }),
  };
}
