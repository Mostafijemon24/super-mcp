import { Errors } from "@super-mcp/core";

/** Bounded admin observation. Callers never supply selectors. */
export interface PluginRow {
  readonly slug: string;
  readonly version: string;
  readonly targetVersion?: string;
  readonly active: boolean;
  readonly networkActive?: boolean;
  readonly updateAvailable: boolean;
}

export interface ThemeRow {
  readonly slug: string;
  readonly version: string;
  readonly targetVersion?: string;
  readonly active: boolean;
  readonly updateAvailable: boolean;
}

export interface SettingRow {
  readonly key: string;
  readonly value: string;
}

export interface HealthSnapshot {
  readonly wpVersion?: string;
  readonly phpVersion?: string;
  readonly pluginUpdateCount?: number;
  readonly themeUpdateCount?: number;
  readonly status?: string;
  readonly issues?: string;
}

export interface NoticeRow {
  readonly kind: string;
  readonly text: string;
}

export interface AdminElements {
  readonly role?: string;
  readonly accessibleName?: string;
}

const PLUGIN_FIELDS = /([A-Za-z]+)=([^\s]+)/g;
const MAX_ROWS = 50;
const SECRET_LINE = /password|cookie|nonce|token|secret|salt|api[-_]?key|smtp/i;
const SECRET_SETTING = /password|secret|salt|key|token|smtp|mail/i;

/** Settings a read may return. Anything else on the page is dropped. */
export const SETTINGS_ALLOWLIST = [
  "blogname",
  "blogdescription",
  "timezone_string",
  "WPLANG",
  "permalink_structure",
] as const;

export function parsePlugins(text: string): PluginRow[] {
  return parseRows(text, "PLUGIN", (fields) => {
    if (!fields.slug || !fields.version || !/^[a-z0-9-]+$/u.test(fields.slug)) return undefined;
    return {
      slug: fields.slug,
      version: fields.version,
      ...(fields.target ? { targetVersion: fields.target } : {}),
      active: fields.active === "true",
      ...(fields.network ? { networkActive: fields.network === "true" } : {}),
      updateAvailable: fields.update === "true",
    };
  });
}

export function parseThemes(text: string): ThemeRow[] {
  return parseRows(text, "THEME", (fields) => {
    if (!fields.slug || !fields.version || !/^[a-z0-9-]+$/u.test(fields.slug)) return undefined;
    return {
      slug: fields.slug,
      version: fields.version,
      ...(fields.target ? { targetVersion: fields.target } : {}),
      active: fields.active === "true",
      updateAvailable: fields.update === "true",
    };
  });
}

export function parseSettings(text: string): SettingRow[] {
  const rows: SettingRow[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (SECRET_LINE.test(trimmed) && !trimmed.startsWith("SETTING ")) continue;
    const match = /^SETTING key=([A-Za-z0-9_]+) value=(.*)$/u.exec(trimmed);
    if (!match) continue;
    const key = match[1]!;
    if (!(SETTINGS_ALLOWLIST as readonly string[]).includes(key)) continue;
    if (SECRET_SETTING.test(key)) continue;
    rows.push({ key, value: match[2]!.slice(0, 200) });
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

export function parseHealth(text: string): HealthSnapshot {
  const line = text.split("\n").find((item) => item.trim().startsWith("HEALTH "));
  if (!line) return {};
  const fields = fieldsOf(line);
  return {
    ...(fields.wp ? { wpVersion: fields.wp } : {}),
    ...(fields.php ? { phpVersion: fields.php } : {}),
    ...(fields.pluginupdates ? { pluginUpdateCount: Number(fields.pluginupdates) } : {}),
    ...(fields.themeupdates ? { themeUpdateCount: Number(fields.themeupdates) } : {}),
    ...(fields.status ? { status: fields.status } : {}),
    ...(fields.issues ? { issues: fields.issues.slice(0, 160) } : {}),
  };
}

export function parseNotices(text: string): NoticeRow[] {
  const rows: NoticeRow[] = [];
  for (const line of text.split("\n")) {
    const match = /^NOTICE kind=([a-z]+) text=(.*)$/u.exec(line.trim());
    if (!match) continue;
    if (SECRET_LINE.test(match[2]!)) continue;
    rows.push({ kind: match[1]!, text: match[2]!.slice(0, 160) });
    if (rows.length >= 10) break;
  }
  return rows;
}

export function uniqueBySlug<T extends { slug: string }>(rows: readonly T[], slug: string): T {
  const matches = rows.filter((row) => row.slug === slug);
  if (matches.length === 0) throw Errors.notFound(`WordPress target '${slug}' was not found`);
  if (matches.length > 1) {
    throw Errors.requiresInput(`WordPress target '${slug}' is ambiguous`, { slug, matches: matches.length });
  }
  return matches[0]!;
}

export function countNamed(elements: readonly AdminElements[], role: string, name: string): number {
  return elements.filter((element) => element.role === role && element.accessibleName === name).length;
}

/**
 * Classify a WordPress admin page. Browser navigation success is not operation success.
 * `phase` selects the failure used when the page itself is the failure.
 */
export function assertAdminPage(
  input: { readonly url?: string; readonly title?: string; readonly text: string },
  phase: "read" | "verify",
): void {
  const text = input.text.toLowerCase();
  const url = input.url ?? "";
  const title = (input.title ?? "").toLowerCase();
  if (text.includes("briefly unavailable for scheduled maintenance")) {
    if (phase === "verify") {
      throw Errors.verificationFailed("WordPress is in maintenance mode", { reason: "maintenance" });
    }
    throw Errors.browserUnavailable("WordPress site is unavailable", { reason: "site_unavailable" });
  }
  if (text.includes("there has been a critical error")) {
    throw Errors.verificationFailed("WordPress reported a fatal error", { reason: "fatal" });
  }
  if (text.includes("captcha") || text.includes("passkey") || text.includes("two-factor") || text.includes("authenticator")) {
    throw Errors.browserHumanActionRequired("WordPress requires a human authentication step");
  }
  if (url.includes("wp-login.php") || title === "log in") {
    throw Errors.reauthRequired("WordPress admin login is required");
  }
  if (text.includes("sorry, you are not allowed") || text.includes("you do not have permission")) {
    throw Errors.forbidden("WordPress denied access to this admin page");
  }
  if (/plugin-editor|theme-editor|plugin-install|theme-install|user-new\.php|users\.php|phpmyadmin/i.test(url)) {
    throw Errors.capabilityNotSupported("That WordPress admin page is not available");
  }
}

export function looksLikeAdmin(input: { readonly url?: string; readonly title?: string; readonly text: string }): boolean {
  const url = input.url ?? "";
  const title = (input.title ?? "").toLowerCase();
  const text = input.text.toLowerCase();
  return url.includes("/wp-admin") || title.includes("dashboard") || text.includes("wordpress admin");
}

function parseRows<T>(text: string, kind: string, map: (fields: Record<string, string>) => T | undefined): T[] {
  const rows: T[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (SECRET_LINE.test(trimmed)) continue;
    if (!trimmed.startsWith(`${kind} `)) continue;
    const mapped = map(fieldsOf(trimmed));
    if (!mapped) continue;
    rows.push(mapped);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

function fieldsOf(line: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const match of line.matchAll(PLUGIN_FIELDS)) fields[match[1]!.toLowerCase()] = match[2]!;
  return fields;
}
