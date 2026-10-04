import { generateKeyPairSync, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { EnvelopeCipher, CredentialVault, InMemoryVaultStore } from "@super-mcp/security";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  type Connection,
} from "@super-mcp/connections";
import { ConnectionStatus } from "@super-mcp/core";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import {
  GitHubApiClient,
  type GitHubHttpRequest,
  type GitHubHttpResponse,
  type GitHubTransport,
} from "./client.js";
import { githubProvider, GitHubAppProvider } from "./provider.js";
import { GitHubService, type GitHubAccountContext } from "./service.js";
import { createGitHubTools } from "./tools.js";
import { GH_SCOPES, GITHUB_PROVIDER_ID } from "./scopes.js";
import { mapInstallationPermissions } from "./permission-mapper.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const OWNER = "acme";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

interface PR {
  number: number;
  title: string;
  state: string;
  merged: boolean;
  merged_at?: string;
  head: { ref: string; sha: string };
  base: { ref: string };
}
interface Issue {
  id: number;
  number: number;
  title: string;
  state: string;
}
interface Run {
  id: number;
  status: string;
  conclusion?: string;
  run_attempt: number;
}

/** Stateful fake GitHub REST API — mutations change state so verification is real. */
class FakeGitHub implements GitHubTransport {
  lieOnMerge = false;
  mutations = 0;
  repos = new Set<string>(["widgets"]);
  issues = new Map<number, Issue>();
  pulls = new Map<number, PR>();
  runs = new Map<number, Run>();
  files = new Map<string, { content: string; version: number }>();
  nextIssue = 100;
  installationPermissions: Record<string, string> = {
    metadata: "read",
    contents: "write",
    issues: "write",
    pull_requests: "write",
    actions: "write",
    checks: "read",
    deployments: "read",
  };

  private sha(path: string): string {
    return `sha-${path}-${this.files.get(path)?.version ?? 0}`;
  }

  private repoNode(name: string): Record<string, unknown> {
    return {
      id: 1000 + [...this.repos].indexOf(name),
      node_id: `R_${name}`,
      name,
      full_name: `${OWNER}/${name}`,
      owner: { login: OWNER },
      default_branch: "main",
      private: true,
      archived: false,
      visibility: "private",
    };
  }

  async send(req: GitHubHttpRequest): Promise<GitHubHttpResponse> {
    const ok = (body: unknown, status = 200): GitHubHttpResponse => ({
      status,
      headers: { "x-github-request-id": "req-e2e", "x-ratelimit-remaining": "4999" },
      body: JSON.stringify(body),
    });
    const notFound = (): GitHubHttpResponse => ({ status: 404, headers: {}, body: JSON.stringify({ message: "Not Found" }) });
    const url = new URL(req.url);
    const path = url.pathname;
    const m = req.method;

    // App-level (JWT).
    if (m === "GET" && /^\/app\/installations\/\d+$/u.test(path)) {
      return ok({ account: { login: OWNER, type: "Organization" }, repository_selection: "selected", permissions: this.installationPermissions });
    }
    if (m === "POST" && /^\/app\/installations\/\d+\/access_tokens$/u.test(path)) {
      return ok({
        token: "ghs_fake_installation_token",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        permissions: this.installationPermissions,
        repository_selection: "selected",
      });
    }
    if (m === "GET" && path === "/installation/repositories") {
      return ok({ total_count: this.repos.size, repositories: [...this.repos].map((r) => this.repoNode(r)) });
    }

    const repoMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/u);
    if (repoMatch) {
      const owner = repoMatch[1]!;
      const repo = repoMatch[2]!;
      const rest = repoMatch[3] ?? "";
      if (owner !== OWNER || !this.repos.has(repo)) return notFound();

      if (m === "GET" && rest === "") return ok(this.repoNode(repo));
      if (m === "GET" && rest === "/branches") {
        return ok([{ name: "main", protected: false, commit: { sha: "mainsha" } }, { name: "feature", protected: false, commit: { sha: "featsha" } }]);
      }
      if (m === "GET" && rest === "/issues") return ok([...this.issues.values()]);
      const issueGet = rest.match(/^\/issues\/(\d+)$/u);
      if (m === "GET" && issueGet) {
        const i = this.issues.get(Number(issueGet[1]));
        return i ? ok(i) : notFound();
      }
      if (m === "POST" && rest === "/issues") {
        this.mutations += 1;
        const body = JSON.parse(req.body ?? "{}") as { title?: string };
        const number = this.nextIssue++;
        const issue: Issue = { id: number, number, title: body.title ?? "", state: "open" };
        this.issues.set(number, issue);
        return ok(issue, 201);
      }
      if (m === "PATCH" && issueGet) {
        this.mutations += 1;
        const i = this.issues.get(Number(issueGet[1]));
        if (!i) return notFound();
        const body = JSON.parse(req.body ?? "{}") as Partial<Issue>;
        if (body.title !== undefined) i.title = body.title;
        if (body.state !== undefined) i.state = body.state;
        return ok(i);
      }

      const prGet = rest.match(/^\/pulls\/(\d+)$/u);
      if (m === "GET" && prGet) {
        const pr = this.pulls.get(Number(prGet[1]));
        return pr ? ok(pr) : notFound();
      }
      const prMerge = rest.match(/^\/pulls\/(\d+)\/merge$/u);
      if (m === "PUT" && prMerge) {
        this.mutations += 1;
        const pr = this.pulls.get(Number(prMerge[1]));
        if (!pr) return notFound();
        if (!this.lieOnMerge) {
          pr.merged = true;
          pr.merged_at = new Date().toISOString();
          pr.state = "closed";
        }
        return ok({ merged: true, sha: pr.head.sha, message: "Pull Request successfully merged" });
      }

      const contentMatch = rest.match(/^\/contents\/(.+)$/u);
      if (contentMatch) {
        const filePath = decodeURIComponent(contentMatch[1]!);
        if (m === "GET") {
          const f = this.files.get(filePath);
          if (!f) return notFound();
          return ok({
            type: "file",
            encoding: "base64",
            content: Buffer.from(f.content, "utf8").toString("base64"),
            sha: this.sha(filePath),
            size: Buffer.byteLength(f.content),
          });
        }
        if (m === "PUT") {
          this.mutations += 1;
          const body = JSON.parse(req.body ?? "{}") as { content?: string };
          const existing = this.files.get(filePath) ?? { content: "", version: 0 };
          existing.content = Buffer.from(body.content ?? "", "base64").toString("utf8");
          existing.version += 1;
          this.files.set(filePath, existing);
          return ok({ content: { sha: this.sha(filePath) }, commit: { sha: "commit-" + existing.version } });
        }
      }

      const runGet = rest.match(/^\/actions\/runs\/(\d+)$/u);
      if (m === "GET" && runGet) {
        const r = this.runs.get(Number(runGet[1]));
        return r ? ok(r) : notFound();
      }
      const runRerun = rest.match(/^\/actions\/runs\/(\d+)\/rerun$/u);
      if (m === "POST" && runRerun) {
        this.mutations += 1;
        const r = this.runs.get(Number(runRerun[1]));
        if (!r) return notFound();
        r.status = "queued";
        r.run_attempt += 1;
        return ok({}, 201);
      }
    }

    return notFound();
  }
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter((c) => c.status === ConnectionStatus.CONNECTED);
    const scopes = new Set<string>();
    for (const c of conns) for (const s of c.scopes) scopes.add(s);
    return { connected: conns.length > 0, scopes: [...scopes] };
  }
}

class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

interface Harness {
  fake: FakeGitHub;
  service: GitHubService;
  executor: ToolExecutor;
  auditor: CollectingAuditor;
  store: InMemoryConnectionStore;
  connect: (org: string, opts?: { scopes?: readonly string[] }) => Promise<Connection>;
}

function buildHarness(): Harness {
  const fake = new FakeGitHub();
  const client = new GitHubApiClient({ transport: fake, apiVersion: "2026-03-10" });
  const vault = new CredentialVault(
    new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }),
    new InMemoryVaultStore(),
  );
  const store = new InMemoryConnectionStore();
  const manager = new ConnectionManager({
    connections: store,
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://x/cb",
  });
  manager.registerProvider(
    new GitHubAppProvider({ appId: "123", privateKeyPem: PRIVATE_KEY_PEM, appSlug: "super-mcp", client }),
  );
  const service = new GitHubService({ connections: manager, client });

  const registry = new ToolRegistry();
  for (const def of createGitHubTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(githubProvider);
  const auditor = new CollectingAuditor();
  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new StoreChecker(store),
    auditor,
  });

  const connect = async (org: string, opts: { scopes?: readonly string[] } = {}): Promise<Connection> => {
    const scopes = opts.scopes ?? mapInstallationPermissions(fake.installationPermissions);
    const credentialId = await vault.store_({
      organizationId: org,
      ref: "github",
      secret: JSON.stringify({
        accessToken: "ghs_fake_installation_token",
        tokenType: "token",
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scopes,
        installationId: 777,
      }),
    });
    const id = randomUUID();
    const now = new Date().toISOString();
    const account: GitHubAccountContext = {
      accountId: OWNER,
      displayName: OWNER,
      login: OWNER,
      accountType: "Organization",
      installationId: 777,
      repositorySelection: "selected",
      scopes,
      repositories: [...fake.repos].map((name) => ({
        id: 1000 + [...fake.repos].indexOf(name),
        nodeId: `R_${name}`,
        owner: OWNER,
        name,
        fullName: `${OWNER}/${name}`,
        defaultBranch: "main",
        private: true,
        archived: false,
      })),
      discoveredAt: now,
    };
    const conn: Connection = {
      id,
      organizationId: org,
      userId: randomUUID(),
      providerId: GITHUB_PROVIDER_ID,
      status: ConnectionStatus.CONNECTED,
      account: account as unknown as Connection["account"],
      scopes: [...scopes],
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(conn);
    return conn;
  };

  return { fake, service, executor, auditor, store, connect };
}

function principal(org: string, role: Principal["role"] = "MANAGER"): Principal {
  return { userId: randomUUID(), organizationId: org, role };
}
function ctx(p: Principal, approval?: boolean) {
  return {
    principal: p,
    requestId: randomUUID(),
    executionId: randomUUID(),
    ...(approval ? { approval: { approved: true, approvedBy: "tester" } } : {}),
  };
}

const READONLY_SCOPES = [
  GH_SCOPES.METADATA_READ,
  GH_SCOPES.CONTENTS_READ,
  GH_SCOPES.ISSUES_READ,
  GH_SCOPES.PULL_REQUESTS_READ,
  GH_SCOPES.CHECKS_READ,
  GH_SCOPES.ACTIONS_READ,
  GH_SCOPES.DEPLOYMENTS_READ,
];

describe("GitHub vertical (e2e through the universal executor)", () => {
  let h: Harness;
  beforeEach(() => {
    h = buildHarness();
  });

  it("lists accessible repositories", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const out = (await h.executor.execute("github.repositories.list", {}, ctx(p))).output as Array<{ fullName: string }>;
    expect(out.map((r) => r.fullName)).toContain("acme/widgets");
  });

  it("creates an issue and independently verifies it (§20, §40)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const res = await h.executor.execute("github.issue.create", { repository: "acme/widgets", title: "Bug: crash" }, ctx(p));
    const out = res.output as { issue: { number: number; title: string }; verification: { verified: boolean } };
    expect(out.verification.verified).toBe(true);
    expect(h.fake.issues.get(out.issue.number)?.title).toBe("Bug: crash");
  });

  it("closes an issue and verifies the new state (§21)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const created = (await h.executor.execute("github.issue.create", { repository: "acme/widgets", title: "T" }, ctx(p))).output as { issue: { number: number } };
    await h.executor.execute("github.issue.update", { repository: "acme/widgets", number: created.issue.number, state: "closed" }, ctx(p));
    expect(h.fake.issues.get(created.issue.number)?.state).toBe("closed");
  });

  it("blocks a PR merge without approval (approval gate §25)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.pulls.set(10, { number: 10, title: "Feature", state: "open", merged: false, head: { ref: "feature", sha: "abc123" }, base: { ref: "main" } });
    await expect(
      h.executor.execute("github.pull-request.merge", { repository: "acme/widgets", number: 10 }, ctx(p)),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(h.fake.mutations).toBe(0);
  });

  it("merges a PR with approval and independently verifies merged=true (§25, §40)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.pulls.set(10, { number: 10, title: "Feature", state: "open", merged: false, head: { ref: "feature", sha: "abc123" }, base: { ref: "main" } });
    const res = await h.executor.execute(
      "github.pull-request.merge",
      { repository: "acme/widgets", number: 10, expectedHeadSha: "abc123" },
      ctx(p, true),
    );
    expect((res.output as { verification: { verified: boolean } }).verification.verified).toBe(true);
    expect(h.fake.pulls.get(10)?.merged).toBe(true);
  });

  it("catches a lying provider: merge 'succeeds' but PR stays open → VERIFICATION_FAILED (§51)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.lieOnMerge = true;
    h.fake.pulls.set(11, { number: 11, title: "Lie", state: "open", merged: false, head: { ref: "feature", sha: "sha11" }, base: { ref: "main" } });
    await expect(
      h.executor.execute("github.pull-request.merge", { repository: "acme/widgets", number: 11 }, ctx(p, true)),
    ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(h.fake.pulls.get(11)?.merged).toBe(false);
    expect(h.auditor.entries.some((e) => e.toolId === "github.pull-request.merge" && e.result === "FAILURE")).toBe(true);
  });

  it("rejects a merge when the head SHA changed since approval (§38)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.pulls.set(12, { number: 12, title: "Moved", state: "open", merged: false, head: { ref: "feature", sha: "newsha" }, base: { ref: "main" } });
    await expect(
      h.executor.execute("github.pull-request.merge", { repository: "acme/widgets", number: 12, expectedHeadSha: "oldsha" }, ctx(p, true)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.fake.pulls.get(12)?.merged).toBe(false);
  });

  it("updates a file with a matching expectedSha, verified (§32)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.files.set("src/app.ts", { content: "old", version: 1 });
    const res = await h.executor.execute(
      "github.file.update",
      { repository: "acme/widgets", path: "src/app.ts", content: "new", expectedSha: "sha-src/app.ts-1", commitMessage: "update" },
      ctx(p, true),
    );
    const out = res.output as { sensitive: boolean; verification: { verified: boolean } };
    expect(out.verification.verified).toBe(true);
    expect(out.sensitive).toBe(false);
    expect(h.fake.files.get("src/app.ts")?.content).toBe("new");
  });

  it("refuses a file update when the SHA has changed → CONFLICT (§32)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.files.set("src/app.ts", { content: "old", version: 3 });
    await expect(
      h.executor.execute(
        "github.file.update",
        { repository: "acme/widgets", path: "src/app.ts", content: "x", expectedSha: "stale-sha", commitMessage: "m" },
        ctx(p, true),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("flags a sensitive CI path on update (§33)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.files.set(".github/workflows/deploy.yml", { content: "jobs:", version: 1 });
    const res = await h.executor.execute(
      "github.file.update",
      { repository: "acme/widgets", path: ".github/workflows/deploy.yml", content: "jobs: {}", expectedSha: "sha-.github/workflows/deploy.yml-1", commitMessage: "ci" },
      ctx(p, true),
    );
    expect((res.output as { sensitive: boolean }).sensitive).toBe(true);
  });

  it("rejects path traversal on file read (§31)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(
      h.executor.execute("github.file.read", { repository: "acme/widgets", path: "../../etc/passwd" }, ctx(p)),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("re-runs a workflow (approval-gated) and returns PENDING_VERIFICATION (§28)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    h.fake.runs.set(55, { id: 55, status: "completed", conclusion: "failure", run_attempt: 1 });
    const res = await h.executor.execute("github.actions.run.rerun", { repository: "acme/widgets", runId: 55 }, ctx(p, true));
    expect((res.output as { verificationState: string }).verificationState).toBe("PENDING_VERIFICATION");
    expect(h.fake.runs.get(55)?.run_attempt).toBe(2);
  });

  it("requires the connection scope for a mutation (no silent downgrade §36)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A, { scopes: READONLY_SCOPES });
    h.fake.pulls.set(13, { number: 13, title: "NoScope", state: "open", merged: false, head: { ref: "f", sha: "s" }, base: { ref: "main" } });
    await expect(
      h.executor.execute("github.pull-request.merge", { repository: "acme/widgets", number: 13 }, ctx(p, true)),
    ).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    expect(h.fake.mutations).toBe(0);
  });

  it("denies a mutation when the principal lacks the Super MCP permission", async () => {
    const viewer = principal(ORG_A, "VIEWER");
    await h.connect(ORG_A);
    await expect(
      h.executor.execute("github.issue.create", { repository: "acme/widgets", title: "x" }, ctx(viewer)),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(h.fake.mutations).toBe(0);
  });

  it("returns NOT_FOUND for a repository outside the accessible set (no enumeration §51)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(
      h.executor.execute("github.repository.get", { repository: "acme/secret" }, ctx(p)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("requires explicit connection selection when several exist (§13, §50)", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await h.connect(ORG_A);
    await expect(
      h.executor.execute("github.repositories.list", {}, ctx(p)),
    ).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
  });

  it("prevents cross-tenant use of another org's connection (§51)", async () => {
    const aliceConn = await h.connect(ORG_A);
    await h.connect(ORG_B);
    const mallory = principal(ORG_B);
    const before = h.fake.mutations;
    await expect(
      h.executor.execute("github.repositories.list", { connectionId: aliceConn.id }, ctx(mallory)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.fake.mutations).toBe(before);
  });

  it("surfaces CONNECTION_REQUIRED when the org has no GitHub connection", async () => {
    const p = principal(ORG_A);
    await expect(
      h.executor.execute("github.repositories.list", {}, ctx(p)),
    ).rejects.toMatchObject({ code: "CONNECTION_REQUIRED" });
  });

  it("never leaks the installation token into audit records", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await h.executor.execute("github.repositories.list", {}, ctx(p));
    const dump = JSON.stringify(h.auditor.entries);
    expect(dump).not.toMatch(/ghs_fake_installation_token/u);
  });
});
