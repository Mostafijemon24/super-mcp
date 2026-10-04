import { Errors } from "@super-mcp/core";

/**
 * URL normalization + domain binding (§14, §51). The domain binding is the first
 * line of defense against SSRF-via-target-confusion: a page-analysis request can
 * only ever touch the selected website's own domain.
 */

/** Parse + normalize a URL (lowercase host, drop default port, drop fragment). */
export function normalizeUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw Errors.validation(`Invalid URL: ${input}`);
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme !== "https:" && scheme !== "http:") {
    throw Errors.validation(`Unsupported URL scheme '${scheme}' (http/https only)`);
  }
  url.hostname = url.hostname.toLowerCase();
  url.hash = "";
  if (
    (scheme === "https:" && url.port === "443") ||
    (scheme === "http:" && url.port === "80")
  ) {
    url.port = "";
  }
  return url;
}

/** The hostname with a single leading `www.` removed (for comparison only). */
export function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/**
 * True when `candidate` belongs to the same site as `base`: identical host, or a
 * subdomain of the base's (www-stripped) host. Conservative by design — we do not
 * attempt cross-registrable-domain matching.
 */
export function isSameSite(candidate: URL, base: URL): boolean {
  const c = candidate.hostname.toLowerCase();
  const b = stripWww(base.hostname);
  if (c === b) return true;
  if (stripWww(c) === b) return true;
  return c.endsWith(`.${b}`);
}

/**
 * Validate that a requested URL is within the selected website's domain, and
 * return the normalized URL. Throws a typed error (via caller) otherwise.
 */
export function assertWithinWebsite(requested: string, websiteUrl: string): URL {
  const req = normalizeUrl(requested);
  const site = normalizeUrl(websiteUrl);
  if (!isSameSite(req, site)) {
    // Caller maps this to SeoErrors.targetNotAllowed with the website domain.
    throw Errors.validation("Target URL is outside the selected website", {
      reason: "target_not_allowed",
      requested: req.toString(),
      website: stripWww(site.hostname),
    });
  }
  return req;
}

/** Resolve a possibly-relative href against a base, returning undefined on failure. */
export function resolveHref(href: string, base: URL): URL | undefined {
  try {
    const u = new URL(href, base);
    const scheme = u.protocol.toLowerCase();
    if (scheme !== "https:" && scheme !== "http:") return undefined;
    u.hash = "";
    return u;
  } catch {
    return undefined;
  }
}
