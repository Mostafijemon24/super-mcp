import { describe, expect, it } from "vitest";
import { GitHubApiClient, type GitHubHttpRequest, type GitHubHttpResponse, type GitHubTransport } from "./client.js";

class RecordingTransport implements GitHubTransport {
  readonly requests: GitHubHttpRequest[] = [];
  constructor(private readonly handler: (req: GitHubHttpRequest) => GitHubHttpResponse) {}
  async send(req: GitHubHttpRequest): Promise<GitHubHttpResponse> {
    this.requests.push(req);
    return this.handler(req);
  }
}

const ok = (body: unknown, headers: Record<string, string> = {}): GitHubHttpResponse => ({
  status: 200,
  headers: { "x-github-request-id": "req-1", ...headers },
  body: JSON.stringify(body),
});

describe("GitHubApiClient (CONTRACT)", () => {
  it("sends bearer auth, pinned version, accept + user-agent; never the token in the URL", async () => {
    const t = new RecordingTransport(() => ok({ id: 1, full_name: "acme/widgets" }));
    const client = new GitHubApiClient({ transport: t, apiVersion: "2026-03-10" });
    await client.getRepository("tok-secret", "acme", "widgets");
    const req = t.requests[0]!;
    expect(req.url).toBe("https://api.github.com/repos/acme/widgets");
    expect(req.url).not.toMatch(/tok-secret/u);
    expect(req.headers.authorization).toBe("Bearer tok-secret");
    expect(req.headers.accept).toBe("application/vnd.github+json");
    expect(req.headers["x-github-api-version"]).toBe("2026-03-10");
    expect(req.headers["user-agent"]).toMatch(/super-mcp/u);
  });

  it("parses an installation token response", async () => {
    const t = new RecordingTransport((req) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("https://api.github.com/app/installations/42/access_tokens");
      return ok({ token: "ghs_abc", expires_at: "2026-10-04T12:00:00Z", permissions: { contents: "read" }, repository_selection: "selected" });
    });
    const client = new GitHubApiClient({ transport: t });
    const res = await client.createInstallationToken("jwt", 42);
    expect(res.token).toBe("ghs_abc");
    expect(res.permissions).toEqual({ contents: "read" });
    expect(res.repositorySelection).toBe("selected");
  });

  it("follows pagination up to the item cap", async () => {
    const t = new RecordingTransport((req) => {
      const page = new URL(req.url).searchParams.get("page");
      // Two full pages of 2 then a short page ends it.
      if (page === "1") return ok([{ name: "a" }, { name: "b" }]);
      if (page === "2") return ok([{ name: "c" }]);
      return ok([]);
    });
    const client = new GitHubApiClient({ transport: t, perPage: 2, maxItems: 500 });
    const res = await client.listBranches("tok", "acme", "widgets");
    expect(res.data.map((d) => d.name)).toEqual(["a", "b", "c"]);
    expect(t.requests.length).toBe(2);
  });

  it("unwraps keyed collections (installation repositories)", async () => {
    const t = new RecordingTransport(() => ok({ total_count: 1, repositories: [{ id: 7, name: "x" }] }));
    const client = new GitHubApiClient({ transport: t });
    const res = await client.listInstallationRepositories("tok");
    expect(res.data).toEqual([{ id: 7, name: "x" }]);
  });

  it("normalizes a 404 to NOT_FOUND", async () => {
    const t = new RecordingTransport(() => ({ status: 404, headers: {}, body: JSON.stringify({ message: "Not Found" }) }));
    const client = new GitHubApiClient({ transport: t });
    await expect(client.getRepository("tok", "acme", "ghost")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("captures rate-limit metadata", async () => {
    const t = new RecordingTransport(() => ok({ id: 1 }, { "x-ratelimit-remaining": "4998", "x-ratelimit-limit": "5000" }));
    const client = new GitHubApiClient({ transport: t });
    const res = await client.getRepository("tok", "acme", "widgets");
    expect(res.rateLimit).toMatchObject({ remaining: 4998, limit: 5000 });
  });

  it("validates owner/repo segments", async () => {
    const t = new RecordingTransport(() => ok({}));
    const client = new GitHubApiClient({ transport: t });
    await expect(client.getRepository("tok", "bad owner", "x")).rejects.toMatchObject({ code: "VALIDATION" });
    expect(t.requests.length).toBe(0);
  });

  it("sends a JSON body on mutations", async () => {
    const t = new RecordingTransport((req) => {
      expect(req.headers["content-type"]).toBe("application/json");
      expect(JSON.parse(req.body!)).toEqual({ title: "Bug" });
      return ok({ number: 5, title: "Bug" });
    });
    const client = new GitHubApiClient({ transport: t });
    const res = await client.createIssue("tok", "acme", "widgets", { title: "Bug" });
    expect((res.data as { number: number }).number).toBe(5);
  });
});
