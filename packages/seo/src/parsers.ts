import type { StructuredDataItem } from "./types.js";
import { resolveHref } from "./url.js";

/**
 * Deterministic parsers for HTML / robots.txt / sitemap XML / structured data
 * (§7, §16, §18, §19, §20, §56). These are PURE functions over strings, tested
 * against controlled fixtures. They extract evidence only — they never fetch and
 * never decide policy (that is the engine's job).
 *
 * Regex-based extraction is intentional: it is dependency-free, bounded, and
 * sufficient for SEO metadata signals. It is NOT a full DOM and is documented as
 * a heuristic where that matters (e.g. link extraction).
 */

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let m: RegExpExecArray | null;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(tag)) !== null) {
    const name = m[1]!.toLowerCase();
    const value = m[3] ?? m[4] ?? m[5] ?? "";
    attrs[name] = decodeEntities(value);
  }
  return attrs;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function allTags(html: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  return html.match(re) ?? [];
}

function firstGroup(html: string, re: RegExp): string | undefined {
  const m = re.exec(html);
  return m?.[1]?.trim();
}

export interface ParsedHtml {
  title?: string;
  metaDescription?: string;
  canonical?: string;
  robotsMeta?: string;
  h1: string[];
  headingOutline: Array<{ level: number; text: string }>;
  hreflang: Array<{ lang: string; href: string }>;
  openGraph: Record<string, string>;
  twitter: Record<string, string>;
  structuredData: StructuredDataItem[];
  images: { total: number; withAlt: number; withoutAlt: number };
  internalLinks: string[];
  externalLinks: string[];
  wordCount: number;
}

/** Parse SEO-relevant signals from an HTML document (§14). */
export function parseHtmlSeo(html: string, pageUrl: URL): ParsedHtml {
  const stripped = stripScriptsAndStyles(html);

  const title = firstGroup(html, /<title[^>]*>([\s\S]*?)<\/title>/i);

  let metaDescription: string | undefined;
  let robotsMeta: string | undefined;
  const openGraph: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  for (const tag of allTags(html, "meta")) {
    const a = parseAttrs(tag);
    const name = (a["name"] ?? "").toLowerCase();
    const prop = (a["property"] ?? "").toLowerCase();
    const content = a["content"];
    if (content === undefined) continue;
    if (name === "description") metaDescription = content;
    else if (name === "robots") robotsMeta = content;
    else if (prop.startsWith("og:")) openGraph[prop] = content;
    else if (name.startsWith("twitter:")) twitter[name] = content;
  }

  let canonical: string | undefined;
  const hreflang: Array<{ lang: string; href: string }> = [];
  for (const tag of allTags(html, "link")) {
    const a = parseAttrs(tag);
    const rel = (a["rel"] ?? "").toLowerCase();
    if (rel === "canonical" && a["href"]) canonical = a["href"];
    if (rel === "alternate" && a["hreflang"] && a["href"]) {
      hreflang.push({ lang: a["hreflang"], href: a["href"] });
    }
  }

  const h1: string[] = [];
  const headingOutline: Array<{ level: number; text: string }> = [];
  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headingRe.exec(html)) !== null) {
    const level = Number(hm[1]);
    const text = stripTags(hm[2] ?? "").trim();
    headingOutline.push({ level, text });
    if (level === 1) h1.push(text);
  }

  // Images + alt coverage.
  let total = 0;
  let withAlt = 0;
  for (const tag of allTags(html, "img")) {
    total += 1;
    const a = parseAttrs(tag);
    if (typeof a["alt"] === "string" && a["alt"].trim().length > 0) withAlt += 1;
  }

  // Links (heuristic: anchor hrefs resolved against the page URL).
  const internal = new Set<string>();
  const external = new Set<string>();
  const aRe = /<a\b[^>]*>/gi;
  let am: RegExpExecArray | null;
  while ((am = aRe.exec(html)) !== null) {
    const a = parseAttrs(am[0]!);
    const href = a["href"];
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) continue;
    const resolved = resolveHref(href, pageUrl);
    if (!resolved) continue;
    if (resolved.hostname.toLowerCase() === pageUrl.hostname.toLowerCase()) {
      internal.add(resolved.toString());
    } else {
      external.add(resolved.toString());
    }
  }

  const wordCount = stripTags(stripped)
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean).length;

  return {
    ...(title !== undefined ? { title: decodeEntities(title) } : {}),
    ...(metaDescription !== undefined ? { metaDescription } : {}),
    ...(canonical !== undefined ? { canonical } : {}),
    ...(robotsMeta !== undefined ? { robotsMeta } : {}),
    h1,
    headingOutline,
    hreflang,
    openGraph,
    twitter,
    structuredData: parseStructuredData(html),
    images: { total, withAlt, withoutAlt: total - withAlt },
    internalLinks: [...internal],
    externalLinks: [...external],
    wordCount,
  };
}

function stripScriptsAndStyles(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "));
}

/** Parse JSON-LD structured data blocks (§20). Microdata/RDFa are out of scope. */
export function parseStructuredData(html: string): StructuredDataItem[] {
  const items: StructuredDataItem[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[1] ?? "").trim();
    if (!raw) continue;
    try {
      const json = JSON.parse(raw) as unknown;
      const nodes = Array.isArray(json)
        ? json
        : isGraph(json)
          ? (json["@graph"] as unknown[])
          : [json];
      const types = new Set<string>();
      for (const node of nodes) {
        const t = extractType(node);
        for (const x of t) types.add(x);
      }
      items.push({ format: "JSON_LD", types: [...types], valid: true, errors: [] });
    } catch (e) {
      items.push({
        format: "JSON_LD",
        types: [],
        valid: false,
        errors: [e instanceof Error ? e.message : "invalid JSON-LD"],
      });
    }
  }
  return items;
}

function isGraph(v: unknown): v is Record<string, unknown[]> {
  return typeof v === "object" && v !== null && Array.isArray((v as Record<string, unknown>)["@graph"]);
}

function extractType(node: unknown): string[] {
  if (typeof node !== "object" || node === null) return [];
  const t = (node as Record<string, unknown>)["@type"];
  if (typeof t === "string") return [t];
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === "string");
  return [];
}

// ── robots.txt ────────────────────────────────────────────────────────────

export interface RobotsGroup {
  readonly userAgents: string[];
  readonly allow: string[];
  readonly disallow: string[];
}

export interface ParsedRobots {
  readonly groups: RobotsGroup[];
  readonly sitemaps: string[];
  readonly errors: string[];
}

/** Parse robots.txt into user-agent groups + sitemap references (§19). */
export function parseRobots(text: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  const errors: string[] = [];
  let current: RobotsGroup | undefined;
  let lastWasUserAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) {
      errors.push(`Malformed line: ${rawLine.trim()}`);
      continue;
    }
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === "user-agent") {
      if (!current || !lastWasUserAgent) {
        current = { userAgents: [], allow: [], disallow: [] };
        groups.push(current);
      }
      current.userAgents.push(value);
      lastWasUserAgent = true;
      continue;
    }
    lastWasUserAgent = false;
    if (field === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (!current) {
      current = { userAgents: ["*"], allow: [], disallow: [] };
      groups.push(current);
    }
    if (field === "allow") current.allow.push(value);
    else if (field === "disallow") current.disallow.push(value);
  }

  return { groups, sitemaps, errors };
}

/**
 * Heuristic path matcher for a given user-agent (§19). Uses the most-specific
 * matching rule (longest path), the Google-compatible default. This is a
 * heuristic and is labeled as such — it is not a full robots.txt spec engine.
 */
export function robotsAllows(parsed: ParsedRobots, path: string, userAgent = "*"): boolean {
  const ua = userAgent.toLowerCase();
  const applicable =
    parsed.groups.find((g) => g.userAgents.some((a) => a.toLowerCase() === ua)) ??
    parsed.groups.find((g) => g.userAgents.includes("*"));
  if (!applicable) return true;

  let decision = true;
  let bestLen = -1;
  for (const rule of [
    ...applicable.disallow.map((p) => ({ p, allow: false })),
    ...applicable.allow.map((p) => ({ p, allow: true })),
  ]) {
    if (rule.p === "") continue;
    if (path.startsWith(rule.p) && rule.p.length > bestLen) {
      bestLen = rule.p.length;
      decision = rule.allow;
    }
  }
  return decision;
}

// ── sitemap XML ─────────────────────────────────────────────────────────────

export interface ParsedSitemap {
  readonly kind: "urlset" | "sitemapindex" | "unknown";
  readonly urls: string[];
  readonly count: number;
  readonly truncated: boolean;
  readonly errors: string[];
}

/** Parse a sitemap (or sitemap index) with a hard URL cap (§18, §41). */
export function parseSitemap(xml: string, maxUrls = 50_000): ParsedSitemap {
  const errors: string[] = [];
  const trimmed = xml.trim();
  if (!trimmed.startsWith("<")) {
    return { kind: "unknown", urls: [], count: 0, truncated: false, errors: ["Not XML"] };
  }
  const isIndex = /<sitemapindex[\s>]/i.test(trimmed);
  const isUrlset = /<urlset[\s>]/i.test(trimmed);
  const kind: ParsedSitemap["kind"] = isIndex ? "sitemapindex" : isUrlset ? "urlset" : "unknown";

  const locs: string[] = [];
  const re = /<loc>\s*([\s\S]*?)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  let truncated = false;
  while ((m = re.exec(trimmed)) !== null) {
    if (locs.length >= maxUrls) {
      truncated = true;
      break;
    }
    const loc = decodeEntities((m[1] ?? "").trim());
    if (loc) locs.push(loc);
  }
  if (kind === "unknown") errors.push("Missing <urlset> or <sitemapindex> root");
  return { kind, urls: locs, count: locs.length, truncated, errors };
}
