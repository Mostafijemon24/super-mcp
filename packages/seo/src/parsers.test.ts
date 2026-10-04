import { describe, expect, it } from "vitest";
import { parseHtmlSeo, parseRobots, parseSitemap, parseStructuredData, robotsAllows } from "./parsers.js";
import { normalizeUrl } from "./url.js";

// ── Controlled HTML/XML FIXTURES (not live websites) ─────────────────────────

const PAGE_URL = normalizeUrl("https://example.com/");

const FIXTURE_GOOD = `<!doctype html><html><head>
  <title>Example Home</title>
  <meta name="description" content="A good description that is sufficiently long for SEO." />
  <link rel="canonical" href="https://example.com/" />
  <meta name="robots" content="index,follow" />
  <meta property="og:title" content="OG Example" />
  <meta name="twitter:card" content="summary" />
  <link rel="alternate" hreflang="en" href="https://example.com/en" />
  <script type="application/ld+json">{"@type":"Organization","name":"Example"}</script>
</head><body>
  <h1>Welcome</h1>
  <h2>Section</h2>
  <img src="a.png" alt="A" /><img src="b.png" />
  <a href="/about">About</a><a href="https://other.com">External</a><a href="#top">Top</a>
  <p>${"word ".repeat(120)}</p>
</body></html>`;

const FIXTURE_MISSING = `<!doctype html><html><head>
  <meta name="robots" content="noindex" />
</head><body><p>short</p></body></html>`;

const FIXTURE_BAD_JSONLD = `<html><head>
  <script type="application/ld+json">{ not valid json }</script>
</head><body><h1>a</h1><h1>b</h1></body></html>`;

describe("parseHtmlSeo (UNIT, fixtures)", () => {
  it("extracts metadata, headings, links, images, structured data", () => {
    const p = parseHtmlSeo(FIXTURE_GOOD, PAGE_URL);
    expect(p.title).toBe("Example Home");
    expect(p.metaDescription).toContain("good description");
    expect(p.canonical).toBe("https://example.com/");
    expect(p.robotsMeta).toBe("index,follow");
    expect(p.h1).toEqual(["Welcome"]);
    expect(p.headingOutline.map((h) => h.level)).toEqual([1, 2]);
    expect(p.hreflang[0]).toEqual({ lang: "en", href: "https://example.com/en" });
    expect(p.openGraph["og:title"]).toBe("OG Example");
    expect(p.twitter["twitter:card"]).toBe("summary");
    expect(p.images).toEqual({ total: 2, withAlt: 1, withoutAlt: 1 });
    expect(p.internalLinks).toContain("https://example.com/about");
    expect(p.externalLinks).toContain("https://other.com/");
    expect(p.internalLinks.some((l) => l.includes("#top"))).toBe(false);
    expect(p.structuredData[0]).toMatchObject({ valid: true, types: ["Organization"] });
    expect(p.wordCount).toBeGreaterThan(100);
  });

  it("reports absences for a minimal/noindex page", () => {
    const p = parseHtmlSeo(FIXTURE_MISSING, PAGE_URL);
    expect(p.title).toBeUndefined();
    expect(p.metaDescription).toBeUndefined();
    expect(p.robotsMeta).toBe("noindex");
    expect(p.h1).toEqual([]);
  });

  it("flags invalid JSON-LD and counts multiple H1", () => {
    const p = parseHtmlSeo(FIXTURE_BAD_JSONLD, PAGE_URL);
    expect(p.structuredData[0]!.valid).toBe(false);
    expect(p.h1.length).toBe(2);
  });

  it("parseStructuredData handles @graph arrays", () => {
    const items = parseStructuredData(
      `<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":["Article","NewsArticle"]}]}</script>`,
    );
    expect(items[0]!.types).toEqual(expect.arrayContaining(["WebSite", "Article", "NewsArticle"]));
  });
});

describe("parseRobots + robotsAllows (UNIT, §19)", () => {
  const ROBOTS = `# comment
User-agent: *
Disallow: /private
Allow: /private/public
User-agent: BadBot
Disallow: /
Sitemap: https://example.com/sitemap.xml`;

  it("parses groups + sitemaps", () => {
    const r = parseRobots(ROBOTS);
    expect(r.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
    expect(r.groups.length).toBe(2);
    const star = r.groups.find((g) => g.userAgents.includes("*"))!;
    expect(star.disallow).toContain("/private");
    expect(star.allow).toContain("/private/public");
  });

  it("applies most-specific rule (longest match wins)", () => {
    const r = parseRobots(ROBOTS);
    expect(robotsAllows(r, "/private/secret")).toBe(false);
    expect(robotsAllows(r, "/private/public/page")).toBe(true);
    expect(robotsAllows(r, "/")).toBe(true);
    expect(robotsAllows(r, "/anything", "BadBot")).toBe(false);
  });
});

describe("parseSitemap (UNIT, §18)", () => {
  it("parses a urlset", () => {
    const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/b</loc></url></urlset>`;
    const s = parseSitemap(xml);
    expect(s.kind).toBe("urlset");
    expect(s.count).toBe(2);
    expect(s.urls).toContain("https://example.com/a");
  });

  it("parses a sitemapindex and enforces the URL cap", () => {
    const entries = Array.from({ length: 5 }, (_, i) => `<sitemap><loc>https://example.com/s${i}.xml</loc></sitemap>`).join("");
    const s = parseSitemap(`<sitemapindex>${entries}</sitemapindex>`, 3);
    expect(s.kind).toBe("sitemapindex");
    expect(s.count).toBe(3);
    expect(s.truncated).toBe(true);
  });

  it("flags non-XML / unknown root", () => {
    expect(parseSitemap("not xml").errors.length).toBeGreaterThan(0);
    expect(parseSitemap("<html></html>").kind).toBe("unknown");
  });
});
