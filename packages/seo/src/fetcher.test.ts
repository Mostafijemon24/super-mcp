import { describe, expect, it } from "vitest";
import { SafeFetcher, type FetchHttpRequest, type FetchHttpResponse, type HttpTransport } from "./fetcher.js";
import { normalizeUrl } from "./url.js";

/** Programmable transport: map a URL (by predicate) to a canned response. */
class FakeTransport implements HttpTransport {
  constructor(private readonly routes: Array<{ match: (u: string) => boolean; res: FetchHttpResponse }>) {}
  async send(req: FetchHttpRequest): Promise<FetchHttpResponse> {
    const r = this.routes.find((x) => x.match(req.url));
    if (!r) return { status: 404, headers: {}, body: "" };
    return r.res;
  }
}

const html = (body: string): FetchHttpResponse => ({
  status: 200,
  headers: { "content-type": "text/html; charset=utf-8" },
  body,
});

const redirectTo = (loc: string): FetchHttpResponse => ({ status: 302, headers: { location: loc }, body: "" });

// Public resolver by default; specific hosts resolve to private ranges.
const resolver = async (host: string): Promise<string[]> => {
  const map: Record<string, string[]> = {
    "internal.example.test": ["10.0.0.5"],
    "example.com": ["93.184.216.34"],
    "www.example.com": ["93.184.216.34"],
    "evil.com": ["93.184.216.34"],
  };
  return map[host] ?? ["93.184.216.34"];
};

describe("SafeFetcher — SSRF + domain binding (SECURITY, §15, §40)", () => {
  it("blocks a host that resolves to a private IP", async () => {
    const f = new SafeFetcher({ transport: new FakeTransport([{ match: () => true, res: html("x") }]) });
    await expect(f.fetch("https://internal.example.test/", { resolver })).rejects.toThrow(/blocked address|private/i);
  });

  it("blocks a literal link-local / cloud-metadata address", async () => {
    const f = new SafeFetcher({ transport: new FakeTransport([{ match: () => true, res: html("x") }]) });
    await expect(f.fetch("http://169.254.169.254/latest/meta-data", { allowHttp: true, resolver })).rejects.toThrow(
      /blocked|private/i,
    );
  });

  it("blocks a redirect that points into a private network (re-validated per hop)", async () => {
    const transport = new FakeTransport([
      { match: (u) => u.includes("/start"), res: redirectTo("http://169.254.169.254/") },
    ]);
    const f = new SafeFetcher({ transport });
    await expect(
      f.fetch("https://example.com/start", { allowHttp: true, allowHosts: ["example.com"] }),
    ).rejects.toThrow(/blocked|private/i);
  });

  it("enforces domain binding (target + every hop must stay on the site)", async () => {
    const f = new SafeFetcher({ transport: new FakeTransport([{ match: () => true, res: html("x") }]) });
    const site = normalizeUrl("https://example.com");
    await expect(
      f.fetch("https://evil.com/", { bindToSite: site, allowHosts: ["evil.com", "example.com"] }),
    ).rejects.toThrow(/domain|allowed/i);
  });

  it("rejects an off-site redirect under domain binding", async () => {
    const transport = new FakeTransport([
      { match: (u) => u.includes("example.com/start"), res: redirectTo("https://evil.com/") },
      { match: (u) => u.includes("evil.com"), res: html("evil") },
    ]);
    const f = new SafeFetcher({ transport });
    const site = normalizeUrl("https://example.com");
    await expect(
      f.fetch("https://example.com/start", { bindToSite: site, allowHosts: ["example.com", "evil.com"] }),
    ).rejects.toThrow(/domain|allowed/i);
  });

  it("caps redirects", async () => {
    const transport = new FakeTransport([{ match: (u) => u.includes("example.com"), res: redirectTo("https://example.com/next") }]);
    const f = new SafeFetcher({ transport });
    await expect(
      f.fetch("https://example.com/a", { allowHosts: ["example.com"], maxRedirects: 2 }),
    ).rejects.toThrow(/too many redirects/i);
  });

  it("validates content-type when requested", async () => {
    const transport = new FakeTransport([
      { match: () => true, res: { status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF" } },
    ]);
    const f = new SafeFetcher({ transport });
    await expect(
      f.fetch("https://example.com/", { allowHosts: ["example.com"], expectContentTypes: ["text/html"] }),
    ).rejects.toThrow(/content-type/i);
  });

  it("follows a same-site redirect and returns the final URL + body", async () => {
    const transport = new FakeTransport([
      { match: (u) => u.endsWith("/start"), res: redirectTo("https://example.com/final") },
      { match: (u) => u.endsWith("/final"), res: html("<html>ok</html>") },
    ]);
    const f = new SafeFetcher({ transport });
    const site = normalizeUrl("https://example.com");
    const res = await f.fetch("https://example.com/start", { bindToSite: site, allowHosts: ["example.com"] });
    expect(res.finalUrl).toBe("https://example.com/final");
    expect(res.body).toContain("ok");
    expect(res.redirects).toBe(1);
  });
});
