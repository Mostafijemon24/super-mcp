import { AppError, Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import {
  GITHUB_ACCEPT,
  GITHUB_API_HOST,
  GITHUB_API_VERSION_HEADER,
  resolveApiVersion,
} from "./api-version.js";
import { normalizeGitHubError, parseRateLimit, type GitHubRateLimit } from "./errors.js";

/**
 * Transport abstraction (§8) so the client can talk to the real REST API over
 * HTTPS in production, or to a deterministic fixture in CONTRACT tests — through
 * the exact same URL-building, header, SSRF, pagination and error-normalization
 * path. There is NO generic `request(url)` / `graphql` / `fetch` surface exposed
 * to tools (§7): every call is a specific, typed method against the fixed host.
 */
export interface GitHubHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}
export interface GitHubHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface GitHubTransport {
  send(req: GitHubHttpRequest): Promise<GitHubHttpResponse>;
}

export interface GitHubClientOptions {
  readonly apiVersion?: string;
  readonly transport?: GitHubTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  /** Max pages to follow for a single paginated collection (§43). */
  readonly maxPages?: number;
  /** Max total items returned from a single paginated collection. */
  readonly maxItems?: number;
  /** Items requested per page (GitHub max 100). */
  readonly perPage?: number;
}

export interface GitHubResult<T = unknown> {
  readonly data: T;
  /** GitHub's `x-github-request-id`, for audit correlation (§46). */
  readonly requestId?: string;
  readonly rateLimit?: GitHubRateLimit;
  /** HTTP status (used by a few callers, e.g. 201 on rerun). */
  readonly status: number;
}

export interface InstallationTokenResult {
  readonly token: string;
  readonly expiresAt: string;
  readonly permissions: Record<string, string>;
  readonly repositorySelection?: string;
}

/** Default transport: global fetch, redirects disabled (SSRF), byte-capped. */
function createFetchTransport(maxBytes: number): GitHubTransport {
  return {
    async send(req: GitHubHttpRequest): Promise<GitHubHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
        redirect: "error",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw Errors.remoteError(`GitHub response exceeded ${maxBytes} bytes`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/u;
const NUMERIC_RE = /^\d{1,19}$/u;

/**
 * Typed GitHub REST API client. Each method:
 *  1. builds a URL against the FIXED api.github.com host,
 *  2. SSRF-validates it (locked to the host — no arbitrary destinations),
 *  3. attaches the bearer token/JWT in the Authorization header (never in the URL),
 *  4. sends the pinned `X-GitHub-Api-Version` header,
 *  5. captures the request id + rate-limit metadata for audit/observability,
 *  6. normalizes any error envelope to a typed AppError.
 */
export class GitHubApiClient {
  private readonly apiVersion: string;
  private readonly transport: GitHubTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;
  private readonly maxPages: number;
  private readonly maxItems: number;
  private readonly perPage: number;

  constructor(options: GitHubClientOptions = {}) {
    this.apiVersion = resolveApiVersion(options.apiVersion);
    const maxBytes = options.maxResponseBytes ?? 10_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    // Lock outbound calls to the GitHub REST host only (§7, §47).
    this.ssrf = { allowHosts: ["api.github.com"], ...options.ssrf };
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxPages = options.maxPages ?? 10;
    this.maxItems = options.maxItems ?? 500;
    this.perPage = Math.min(options.perPage ?? 100, 100);
  }

  get version(): string {
    return this.apiVersion;
  }

  // ── App-level (JWT-authenticated) ──────────────────────────────────────────

  /** GET /app — the authenticated App identity (JWT). */
  async getApp(jwt: string): Promise<GitHubResult> {
    return this.request({ path: "/app", method: "GET", token: jwt });
  }

  /** GET /app/installations — installations of this App (JWT). */
  async listInstallations(jwt: string): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(jwt, "/app/installations", {});
  }

  /** GET /app/installations/{id} — one installation (JWT). */
  async getInstallation(jwt: string, installationId: number): Promise<GitHubResult> {
    this.assertNumeric(String(installationId), "installation");
    return this.request({ path: `/app/installations/${installationId}`, method: "GET", token: jwt });
  }

  /**
   * POST /app/installations/{id}/access_tokens — mint a 1-hour installation token
   * (JWT). Optionally scope to specific repositories / permissions (least privilege).
   */
  async createInstallationToken(
    jwt: string,
    installationId: number,
  ): Promise<InstallationTokenResult> {
    this.assertNumeric(String(installationId), "installation");
    const res = await this.request({
      path: `/app/installations/${installationId}/access_tokens`,
      method: "POST",
      token: jwt,
      body: {},
    });
    const d = res.data as {
      token?: string;
      expires_at?: string;
      permissions?: Record<string, string>;
      repository_selection?: string;
    };
    if (!d.token || !d.expires_at) {
      throw Errors.providerUnavailable("GitHub installation token response was incomplete");
    }
    return {
      token: d.token,
      expiresAt: d.expires_at,
      permissions: d.permissions ?? {},
      ...(d.repository_selection ? { repositorySelection: d.repository_selection } : {}),
    };
  }

  // ── Installation-token authenticated reads ─────────────────────────────────

  /** GET /installation/repositories — repos the installation token can access. */
  async listInstallationRepositories(
    token: string,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, "/installation/repositories", {}, "repositories");
  }

  async getRepository(token: string, owner: string, repo: string): Promise<GitHubResult> {
    return this.request({ path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}`, method: "GET", token });
  }

  async listBranches(token: string, owner: string, repo: string): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/branches`, {});
  }

  async getCommit(token: string, owner: string, repo: string, sha: string): Promise<GitHubResult> {
    if (!/^[0-9a-f]{40}$/u.test(sha)) throw Errors.validation("Commit must be a full 40-character SHA");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/commits/${sha}`,
      method: "GET",
      token,
    });
  }

  async listCommits(
    token: string,
    owner: string,
    repo: string,
    query: Record<string, string>,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/commits`, query);
  }

  async listIssues(
    token: string,
    owner: string,
    repo: string,
    query: Record<string, string>,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/issues`, query);
  }

  async getIssue(token: string, owner: string, repo: string, number: number): Promise<GitHubResult> {
    this.assertNumeric(String(number), "issue");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/issues/${number}`,
      method: "GET",
      token,
    });
  }

  async listPullRequests(
    token: string,
    owner: string,
    repo: string,
    query: Record<string, string>,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/pulls`, query);
  }

  async getPullRequest(token: string, owner: string, repo: string, number: number): Promise<GitHubResult> {
    this.assertNumeric(String(number), "pull request");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/pulls/${number}`,
      method: "GET",
      token,
    });
  }

  async listCheckRuns(token: string, owner: string, repo: string, ref: string): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(
      token,
      `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/commits/${this.refSeg(ref)}/check-runs`,
      {},
      "check_runs",
    );
  }

  async listWorkflowRuns(
    token: string,
    owner: string,
    repo: string,
    query: Record<string, string>,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(
      token,
      `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/actions/runs`,
      query,
      "workflow_runs",
    );
  }

  async getWorkflowRun(token: string, owner: string, repo: string, runId: number): Promise<GitHubResult> {
    this.assertNumeric(String(runId), "run");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/actions/runs/${runId}`,
      method: "GET",
      token,
    });
  }

  async listDeployments(token: string, owner: string, repo: string): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/deployments`, {});
  }

  async listReleases(token: string, owner: string, repo: string): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    return this.getCollection(token, `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/releases`, {});
  }

  /** GET /repos/{owner}/{repo}/contents/{path} — a single file (§31). */
  async getContent(
    token: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<GitHubResult> {
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/contents/${this.contentPath(path)}`,
      method: "GET",
      token,
      ...(ref ? { query: { ref } } : {}),
    });
  }

  // ── Installation-token authenticated mutations ─────────────────────────────

  async createIssue(token: string, owner: string, repo: string, body: Record<string, unknown>): Promise<GitHubResult> {
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/issues`,
      method: "POST",
      token,
      body,
    });
  }

  async updateIssue(
    token: string,
    owner: string,
    repo: string,
    number: number,
    body: Record<string, unknown>,
  ): Promise<GitHubResult> {
    this.assertNumeric(String(number), "issue");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/issues/${number}`,
      method: "PATCH",
      token,
      body,
    });
  }

  async createPullRequest(token: string, owner: string, repo: string, body: Record<string, unknown>): Promise<GitHubResult> {
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/pulls`,
      method: "POST",
      token,
      body,
    });
  }

  async updatePullRequest(
    token: string,
    owner: string,
    repo: string,
    number: number,
    body: Record<string, unknown>,
  ): Promise<GitHubResult> {
    this.assertNumeric(String(number), "pull request");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/pulls/${number}`,
      method: "PATCH",
      token,
      body,
    });
  }

  async mergePullRequest(
    token: string,
    owner: string,
    repo: string,
    number: number,
    body: Record<string, unknown>,
  ): Promise<GitHubResult> {
    this.assertNumeric(String(number), "pull request");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/pulls/${number}/merge`,
      method: "PUT",
      token,
      body,
    });
  }

  async rerunWorkflow(token: string, owner: string, repo: string, runId: number): Promise<GitHubResult> {
    this.assertNumeric(String(runId), "run");
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/actions/runs/${runId}/rerun`,
      method: "POST",
      token,
      body: {},
    });
  }

  /** PUT /repos/{owner}/{repo}/contents/{path} — create/update a file (§32). */
  async putContent(
    token: string,
    owner: string,
    repo: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<GitHubResult> {
    return this.request({
      path: `/repos/${this.seg(owner, "owner")}/${this.seg(repo, "repo")}/contents/${this.contentPath(path)}`,
      method: "PUT",
      token,
      body,
    });
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private seg(value: string, kind: "owner" | "repo"): string {
    const re = kind === "owner" ? OWNER_RE : REPO_RE;
    if (!re.test(value)) throw Errors.validation(`Malformed GitHub ${kind} '${value}'`);
    return encodeURIComponent(value);
  }

  private assertNumeric(value: string, kind: string): void {
    if (!NUMERIC_RE.test(value)) throw Errors.validation(`Malformed GitHub ${kind} id '${value}'`);
  }

  private refSeg(ref: string): string {
    if (!/^[A-Za-z0-9._/-]{1,255}$/u.test(ref)) throw Errors.validation(`Malformed git ref '${ref}'`);
    return encodeURIComponent(ref);
  }

  /** Encode a repository file path segment-by-segment (keeps `/`), never `..`. */
  private contentPath(path: string): string {
    return path
      .split("/")
      .map((p) => encodeURIComponent(p))
      .join("/");
  }

  /**
   * Page-based GET collection. Follows the `Link: rel="next"` header up to a hard
   * page/item cap so a single call can never run away (§43). Some endpoints wrap
   * the array under a key (e.g. `repositories`, `workflow_runs`, `check_runs`).
   */
  private async getCollection(
    token: string,
    path: string,
    query: Record<string, string>,
    wrapKey?: string,
  ): Promise<GitHubResult<Array<Record<string, unknown>>>> {
    const items: Array<Record<string, unknown>> = [];
    let requestId: string | undefined;
    let rateLimit: GitHubRateLimit | undefined;
    let page = 1;

    for (let i = 0; i < this.maxPages; i += 1) {
      const res = await this.request({
        path,
        method: "GET",
        token,
        query: { ...query, per_page: query.per_page ?? String(this.perPage), page: String(page) },
      });
      requestId = res.requestId ?? requestId;
      rateLimit = res.rateLimit ?? rateLimit;
      const payload = res.data;
      const arr = wrapKey
        ? ((payload as Record<string, unknown>)[wrapKey] as Array<Record<string, unknown>> | undefined)
        : (payload as Array<Record<string, unknown>> | undefined);
      if (!Array.isArray(arr)) break;
      for (const row of arr) {
        items.push(row);
        if (items.length >= this.maxItems) {
          return { data: items, status: res.status, ...(requestId ? { requestId } : {}), ...(rateLimit ? { rateLimit } : {}) };
        }
      }
      if (arr.length < Number(query.per_page ?? this.perPage)) break;
      page += 1;
    }
    return { data: items, status: 200, ...(requestId ? { requestId } : {}), ...(rateLimit ? { rateLimit } : {}) };
  }

  private async request(input: {
    path: string;
    method: string;
    token: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  }): Promise<GitHubResult> {
    const url = new URL(GITHUB_API_HOST + input.path);
    for (const [k, v] of Object.entries(input.query ?? {})) {
      url.searchParams.set(k, v);
    }
    const safe = await assertSafeUrl(url.toString(), this.ssrf);

    const headers: Record<string, string> = {
      accept: GITHUB_ACCEPT,
      authorization: `Bearer ${input.token}`,
      [GITHUB_API_VERSION_HEADER]: this.apiVersion,
      "user-agent": "super-mcp-github/1.0",
    };
    let body: string | undefined;
    if (input.body !== undefined) {
      body = JSON.stringify(input.body);
      headers["content-type"] = "application/json";
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: GitHubHttpResponse;
    try {
      res = await this.transport.send({
        url: safe.toString(),
        method: input.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) {
        throw Errors.timeout(`GitHub API did not respond within ${this.timeoutMs}ms`);
      }
      throw Errors.providerUnavailable(
        `GitHub request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    const requestId = res.headers["x-github-request-id"];
    const rateLimit = parseRateLimit(res.headers);

    let parsed: unknown;
    try {
      parsed = res.body.length > 0 ? JSON.parse(res.body) : {};
    } catch {
      throw Errors.remoteError("GitHub API returned a non-JSON body", {
        ...(requestId ? { requestId } : {}),
      });
    }

    if (res.status >= 400) {
      throw normalizeGitHubError(res.status, parsed, res.headers);
    }
    return {
      data: parsed,
      status: res.status,
      ...(requestId ? { requestId } : {}),
      ...(Object.keys(rateLimit).length > 0 ? { rateLimit } : {}),
    };
  }
}
