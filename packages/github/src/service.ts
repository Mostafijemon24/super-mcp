import { AppError, ConnectionStatus, Errors } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import type { Connection, ConnectionManager } from "@super-mcp/connections";
import type { GitHubApiClient } from "./client.js";
import { GH_SCOPES, GITHUB_PROVIDER_ID, type GitHubScope } from "./scopes.js";
import type { GitHubConnectionAccount } from "./provider.js";
import {
  GitHubRepositoryResolver,
  parseRepoReference,
  parseRepositories,
  normalizeRepository,
} from "./resolvers.js";
import { isSensitivePath, normalizeRepoPath } from "./paths.js";
import {
  MERGE_METHODS,
  type GitHubBranch,
  type GitHubCheck,
  type GitHubCommit,
  type GitHubDeployment,
  type GitHubFile,
  type GitHubIssue,
  type GitHubPullRequest,
  type GitHubRelease,
  type GitHubRepository,
  type GitHubWorkflowRun,
  type IssueState,
  type MergeMethod,
} from "./types.js";

/** GitHub account context persisted in `connection.account`. */
export interface GitHubAccountContext extends GitHubConnectionAccount {
  readonly scopes?: readonly string[];
  readonly repositories?: readonly GitHubRepository[];
  readonly discoveredAt?: string;
}

export interface GitHubSelector {
  readonly connectionId?: string;
}

/** A fully-resolved, ready-to-call target (connection + token + account). */
export interface ResolvedConnection {
  readonly connection: Connection;
  readonly token: string;
  readonly account: GitHubAccountContext;
  readonly scopes: readonly string[];
}

export interface GitHubServiceDeps {
  readonly connections: ConnectionManager;
  readonly client: GitHubApiClient;
  readonly authz?: AuthorizationService;
  readonly providerId?: string;
  /** Max bytes returned by file.read before it is treated as oversized (§31). */
  readonly maxFileBytes?: number;
}

const MAX_FILE_BYTES_DEFAULT = 1_000_000;

// ── normalizers ───────────────────────────────────────────────────────────────

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function normalizeIssue(raw: Record<string, unknown>): GitHubIssue {
  const user = raw.user as { login?: string } | undefined;
  const assignees = Array.isArray(raw.assignees)
    ? (raw.assignees as Array<{ login?: string }>).map((a) => a.login ?? "").filter(Boolean)
    : [];
  const labels = Array.isArray(raw.labels)
    ? (raw.labels as Array<{ name?: string } | string>).map((l) => (typeof l === "string" ? l : l.name ?? "")).filter(Boolean)
    : [];
  const milestone = (raw.milestone as { title?: string } | null | undefined)?.title;
  return {
    id: Number(raw.id ?? 0),
    number: Number(raw.number ?? 0),
    title: String(raw.title ?? ""),
    ...(str(raw.body) ? { body: String(raw.body) } : {}),
    state: String(raw.state ?? ""),
    ...(user?.login ? { author: user.login } : {}),
    assignees,
    labels,
    ...(milestone ? { milestone } : {}),
    ...(raw.comments !== undefined ? { commentsCount: Number(raw.comments) } : {}),
    ...(str(raw.created_at) ? { createdAt: String(raw.created_at) } : {}),
    ...(str(raw.updated_at) ? { updatedAt: String(raw.updated_at) } : {}),
    ...(str(raw.closed_at) ? { closedAt: String(raw.closed_at) } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
    ...(raw.pull_request ? { isPullRequest: true } : {}),
  };
}

function normalizePullRequest(raw: Record<string, unknown>): GitHubPullRequest {
  const user = raw.user as { login?: string } | undefined;
  const head = raw.head as { ref?: string; sha?: string } | undefined;
  const base = raw.base as { ref?: string } | undefined;
  return {
    id: Number(raw.id ?? 0),
    number: Number(raw.number ?? 0),
    title: String(raw.title ?? ""),
    ...(str(raw.body) ? { body: String(raw.body) } : {}),
    state: String(raw.state ?? ""),
    draft: Boolean(raw.draft),
    merged: Boolean(raw.merged),
    ...(str(raw.merged_at) ? { mergedAt: String(raw.merged_at) } : {}),
    ...(raw.mergeable !== undefined ? { mergeable: raw.mergeable as boolean | null } : {}),
    ...(str(raw.mergeable_state) ? { mergeableState: String(raw.mergeable_state) } : {}),
    ...(user?.login ? { author: user.login } : {}),
    headRef: head?.ref ?? "",
    headSha: head?.sha ?? "",
    baseRef: base?.ref ?? "",
    ...(str(raw.created_at) ? { createdAt: String(raw.created_at) } : {}),
    ...(str(raw.updated_at) ? { updatedAt: String(raw.updated_at) } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
  };
}

function normalizeBranch(raw: Record<string, unknown>): GitHubBranch {
  const commit = raw.commit as { sha?: string } | undefined;
  return {
    name: String(raw.name ?? ""),
    protected: Boolean(raw.protected),
    sha: commit?.sha ?? "",
  };
}

function normalizeCommit(raw: Record<string, unknown>): GitHubCommit {
  const commit = raw.commit as { message?: string; author?: { name?: string; date?: string } } | undefined;
  const author = raw.author as { login?: string } | null | undefined;
  return {
    sha: String(raw.sha ?? ""),
    message: commit?.message ?? "",
    ...(author?.login ?? commit?.author?.name ? { author: author?.login ?? commit?.author?.name ?? "" } : {}),
    ...(commit?.author?.date ? { authoredAt: commit.author.date } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
  };
}

function normalizeCheck(raw: Record<string, unknown>): GitHubCheck {
  return {
    id: Number(raw.id ?? 0),
    name: String(raw.name ?? ""),
    status: String(raw.status ?? ""),
    ...(str(raw.conclusion) ? { conclusion: String(raw.conclusion) } : {}),
    ...(str(raw.started_at) ? { startedAt: String(raw.started_at) } : {}),
    ...(str(raw.completed_at) ? { completedAt: String(raw.completed_at) } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
    ...(str(raw.head_sha) ? { sha: String(raw.head_sha) } : {}),
  };
}

function normalizeRun(raw: Record<string, unknown>): GitHubWorkflowRun {
  return {
    id: Number(raw.id ?? 0),
    ...(str(raw.name) ? { name: String(raw.name) } : {}),
    ...(raw.workflow_id !== undefined ? { workflowId: Number(raw.workflow_id) } : {}),
    status: String(raw.status ?? ""),
    ...(str(raw.conclusion) ? { conclusion: String(raw.conclusion) } : {}),
    ...(str(raw.event) ? { event: String(raw.event) } : {}),
    ...(str(raw.head_branch) ? { headBranch: String(raw.head_branch) } : {}),
    ...(str(raw.head_sha) ? { headSha: String(raw.head_sha) } : {}),
    ...(raw.run_number !== undefined ? { runNumber: Number(raw.run_number) } : {}),
    ...(raw.run_attempt !== undefined ? { runAttempt: Number(raw.run_attempt) } : {}),
    ...(str(raw.created_at) ? { createdAt: String(raw.created_at) } : {}),
    ...(str(raw.updated_at) ? { updatedAt: String(raw.updated_at) } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
  };
}

function normalizeDeployment(raw: Record<string, unknown>): GitHubDeployment {
  return {
    id: Number(raw.id ?? 0),
    sha: String(raw.sha ?? ""),
    ref: String(raw.ref ?? ""),
    environment: String(raw.environment ?? ""),
    ...(str(raw.task) ? { task: String(raw.task) } : {}),
    ...(str(raw.created_at) ? { createdAt: String(raw.created_at) } : {}),
    ...(str(raw.updated_at) ? { updatedAt: String(raw.updated_at) } : {}),
    ...(str(raw.url) ? { url: String(raw.url) } : {}),
  };
}

function normalizeRelease(raw: Record<string, unknown>): GitHubRelease {
  return {
    id: Number(raw.id ?? 0),
    tagName: String(raw.tag_name ?? ""),
    ...(str(raw.name) ? { name: String(raw.name) } : {}),
    draft: Boolean(raw.draft),
    prerelease: Boolean(raw.prerelease),
    ...(str(raw.created_at) ? { createdAt: String(raw.created_at) } : {}),
    ...(str(raw.published_at) ? { publishedAt: String(raw.published_at) } : {}),
    ...(str(raw.html_url) ? { url: String(raw.html_url) } : {}),
  };
}

/**
 * GitHubService — the server-side brain of the GitHub vertical.
 *
 * All intelligence (connection/installation/repository resolution, read-before-
 * write, independent verification, sensitive-path classification) lives here. The
 * service NEVER trusts a mutation response as proof (§40): every mutation is
 * independently re-verified by re-reading live state. It never silently selects a
 * connection or repository (§13, §50, §51), and a repository is always validated
 * against the installation's accessible set before use (§10, §11).
 */
export class GitHubService {
  private readonly authz: AuthorizationService;
  private readonly providerId: string;
  private readonly maxFileBytes: number;

  constructor(private readonly deps: GitHubServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.providerId = deps.providerId ?? GITHUB_PROVIDER_ID;
    this.maxFileBytes = deps.maxFileBytes ?? MAX_FILE_BYTES_DEFAULT;
  }

  // ── Connection lifecycle ───────────────────────────────────────────────────

  async listConnections(principal: Principal): Promise<
    Array<{ connectionId: string; status: string; login?: string; accountType?: string; installationId?: number }>
  > {
    const conns = await this.deps.connections.listAccounts(principal.organizationId, this.providerId);
    return conns.map((c) => {
      const account = c.account as GitHubAccountContext | undefined;
      return {
        connectionId: c.id,
        status: c.status,
        ...(account?.login ? { login: account.login } : {}),
        ...(account?.accountType ? { accountType: account.accountType } : {}),
        ...(account?.installationId ? { installationId: account.installationId } : {}),
      };
    });
  }

  /** §12 — list the accounts/installations accessible to this org's connections. */
  async listGitHubAccounts(
    principal: Principal,
    connectionId?: string,
  ): Promise<
    Array<{
      connectionId: string;
      id: number;
      login: string;
      type: string;
      installationId: number;
      repositorySelection?: string;
      permissions: readonly string[];
    }>
  > {
    this.authz.requirePermission(principal, "github.accounts.read");
    const conns = connectionId
      ? [await this.requireConnection(principal, connectionId)]
      : (await this.deps.connections.listAccounts(principal.organizationId, this.providerId)).filter(
          (c) => c.status === ConnectionStatus.CONNECTED,
        );
    return conns.map((c) => {
      const a = c.account as GitHubAccountContext | undefined;
      return {
        connectionId: c.id,
        id: 0,
        login: a?.login ?? "unknown",
        type: a?.accountType ?? "Organization",
        installationId: a?.installationId ?? 0,
        ...(a?.repositorySelection ? { repositorySelection: a.repositorySelection } : {}),
        permissions: c.scopes,
      };
    });
  }

  /** §13 — organizations reachable through the resolved connection. */
  async listOrganizations(
    principal: Principal,
    selector: GitHubSelector,
  ): Promise<Array<{ login: string; type: string }>> {
    this.authz.requirePermission(principal, "github.organizations.read");
    const target = await this.resolveTarget(principal, selector);
    if (target.account.accountType === "Organization") {
      return [{ login: target.account.login, type: "Organization" }];
    }
    return [];
  }

  /** Discover + persist the installation's accessible repositories. */
  async discoverAssets(principal: Principal, connectionId: string): Promise<GitHubRepository[]> {
    this.authz.requirePermission(principal, "github.repositories.read");
    const connection = await this.requireConnection(principal, connectionId);
    const token = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);
    const res = await this.deps.client.listInstallationRepositories(token);
    const repositories = parseRepositories(res.data);
    const prev = connection.account as GitHubAccountContext | undefined;
    const account: GitHubAccountContext = {
      accountId: prev?.accountId ?? "github",
      ...(prev?.displayName ? { displayName: prev.displayName } : {}),
      login: prev?.login ?? "unknown",
      accountType: prev?.accountType ?? "Organization",
      installationId: prev?.installationId ?? 0,
      ...(prev?.repositorySelection ? { repositorySelection: prev.repositorySelection } : {}),
      scopes: connection.scopes,
      repositories,
      discoveredAt: new Date().toISOString(),
    };
    await this.deps.connections.updateAccount(
      connection.id,
      principal.organizationId,
      account as unknown as Connection["account"],
    );
    return repositories;
  }

  // ── Target resolution ──────────────────────────────────────────────────────

  private async requireConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.deps.connections.getConnection(connectionId, principal.organizationId);
    if (!connection || connection.providerId !== this.providerId) {
      throw Errors.notFound(`GitHub connection '${connectionId}' not found`);
    }
    if (connection.status !== ConnectionStatus.CONNECTED) {
      if (
        connection.status === ConnectionStatus.REVOKED ||
        connection.status === ConnectionStatus.EXPIRED ||
        connection.status === ConnectionStatus.REAUTH_REQUIRED
      ) {
        throw Errors.connectionRevoked(`GitHub connection is ${connection.status}`);
      }
      throw Errors.connectionRequired(this.providerId, `GitHub connection is ${connection.status}`);
    }
    return connection;
  }

  private async resolveConnection(principal: Principal, selector: GitHubSelector): Promise<Connection> {
    if (selector.connectionId) return this.requireConnection(principal, selector.connectionId);
    const conns = (await this.deps.connections.listAccounts(principal.organizationId, this.providerId)).filter(
      (c) => c.status === ConnectionStatus.CONNECTED,
    );
    if (conns.length === 0) throw Errors.connectionRequired(this.providerId, "No connected GitHub account");
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple GitHub connections exist; specify connectionId", {
        connectionIds: conns.map((c) => c.id),
      });
    }
    return conns[0]!;
  }

  async resolveTarget(principal: Principal, selector: GitHubSelector): Promise<ResolvedConnection> {
    const connection = await this.resolveConnection(principal, selector);
    const account = (connection.account as GitHubAccountContext | undefined) ?? {
      accountId: "github",
      login: "unknown",
      accountType: "Organization",
      installationId: 0,
    };
    const token = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);
    return { connection, token, account, scopes: connection.scopes };
  }

  private assertScope(target: ResolvedConnection, scope: GitHubScope): void {
    if (!target.scopes.includes(scope)) throw Errors.scopeRequired([scope]);
  }

  /**
   * Resolve a repository reference against the installation's accessible set (§10,
   * §11, §14). Never calls GitHub for an arbitrary owner/repo (which would leak the
   * existence of inaccessible repositories, §51).
   */
  async resolveRepo(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
  ): Promise<GitHubRepository> {
    let repos = target.account.repositories ?? [];
    if (repos.length === 0) {
      repos = await this.discoverAssets(principal, target.connection.id);
    }
    const ref = parseRepoReference(repoRef);
    const repo = GitHubRepositoryResolver.resolveTarget(repos, ref);
    // Installation isolation (§11): a resolved repo must belong to the installation
    // account. The accessible set already guarantees this; assert as defense.
    if (repo.owner.toLowerCase() !== target.account.login.toLowerCase()) {
      throw Errors.notFound(`Repository '${repo.fullName}' is not part of this installation`);
    }
    return repo;
  }

  // ── Reads ──────────────────────────────────────────────────────────────────

  async testConnection(principal: Principal, selector: GitHubSelector): Promise<{
    connected: boolean;
    login: string;
    accountType: string;
    installationId: number;
    repositorySelection?: string;
    apiVersion: string;
    capabilities: readonly string[];
    rateLimit?: unknown;
  }> {
    const target = await this.resolveTarget(principal, selector);
    const res = await this.deps.client.listInstallationRepositories(target.token);
    return {
      connected: true,
      login: target.account.login,
      accountType: target.account.accountType,
      installationId: target.account.installationId,
      ...(target.account.repositorySelection ? { repositorySelection: target.account.repositorySelection } : {}),
      apiVersion: this.deps.client.version,
      capabilities: target.scopes,
      ...(res.rateLimit ? { rateLimit: res.rateLimit } : {}),
    };
  }

  async listRepositories(
    principal: Principal,
    target: ResolvedConnection,
    filters: { visibility?: string; archived?: boolean; search?: string },
  ): Promise<GitHubRepository[]> {
    this.assertScope(target, GH_SCOPES.METADATA_READ);
    let repos = target.account.repositories ?? [];
    if (repos.length === 0) repos = await this.discoverAssets(principal, target.connection.id);
    let out = [...repos];
    if (filters.visibility === "public") out = out.filter((r) => !r.private);
    if (filters.visibility === "private") out = out.filter((r) => r.private);
    if (filters.archived === false) out = out.filter((r) => !r.archived);
    if (filters.archived === true) out = out.filter((r) => r.archived);
    if (filters.search) {
      const q = filters.search.toLowerCase();
      out = out.filter((r) => r.name.toLowerCase().includes(q) || r.fullName.toLowerCase().includes(q));
    }
    return out;
  }

  async getRepository(principal: Principal, target: ResolvedConnection, repoRef: string): Promise<GitHubRepository> {
    this.assertScope(target, GH_SCOPES.METADATA_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.getRepository(target.token, repo.owner, repo.name);
    return normalizeRepository(res.data as Record<string, unknown>);
  }

  async listBranches(principal: Principal, target: ResolvedConnection, repoRef: string): Promise<GitHubBranch[]> {
    this.assertScope(target, GH_SCOPES.METADATA_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.listBranches(target.token, repo.owner, repo.name);
    return res.data.map(normalizeBranch);
  }

  async listCommits(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    filters: { sha?: string; author?: string; path?: string; since?: string; until?: string },
  ): Promise<GitHubCommit[]> {
    this.assertScope(target, GH_SCOPES.CONTENTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const query: Record<string, string> = {
      ...(filters.sha ? { sha: filters.sha } : {}),
      ...(filters.author ? { author: filters.author } : {}),
      ...(filters.path ? { path: filters.path } : {}),
      ...(filters.since ? { since: filters.since } : {}),
      ...(filters.until ? { until: filters.until } : {}),
    };
    const res = await this.deps.client.listCommits(target.token, repo.owner, repo.name, query);
    return res.data.map(normalizeCommit);
  }

  /** Exact commit. Branch names and short SHAs are rejected before any request. */
  async getCommit(principal: Principal, target: ResolvedConnection, repoRef: string, sha: string): Promise<GitHubCommit> {
    this.assertScope(target, GH_SCOPES.CONTENTS_READ);
    if (!/^[0-9a-f]{40}$/u.test(sha)) {
      throw Errors.validation("Commit must be a full 40-character lowercase SHA");
    }
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.getCommit(target.token, repo.owner, repo.name, sha);
    const commit = normalizeCommit(res.data as Record<string, unknown>);
    if (commit.sha !== sha) throw Errors.conflict("GitHub returned a different commit than requested");
    return commit;
  }

  async listIssues(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    filters: { state?: string; labels?: string; assignee?: string; milestone?: string; sort?: string; direction?: string },
  ): Promise<GitHubIssue[]> {
    this.assertScope(target, GH_SCOPES.ISSUES_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const query: Record<string, string> = {
      ...(filters.state ? { state: filters.state } : {}),
      ...(filters.labels ? { labels: filters.labels } : {}),
      ...(filters.assignee ? { assignee: filters.assignee } : {}),
      ...(filters.milestone ? { milestone: filters.milestone } : {}),
      ...(filters.sort ? { sort: filters.sort } : {}),
      ...(filters.direction ? { direction: filters.direction } : {}),
    };
    const res = await this.deps.client.listIssues(target.token, repo.owner, repo.name, query);
    // Exclude PRs from the issues list (GitHub returns PRs under /issues).
    return res.data.map(normalizeIssue).filter((i) => !i.isPullRequest);
  }

  async getIssue(principal: Principal, target: ResolvedConnection, repoRef: string, number: number): Promise<GitHubIssue> {
    this.assertScope(target, GH_SCOPES.ISSUES_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.getIssue(target.token, repo.owner, repo.name, number);
    return normalizeIssue(res.data as Record<string, unknown>);
  }

  async listPullRequests(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    filters: { state?: string; base?: string; sort?: string; direction?: string },
  ): Promise<GitHubPullRequest[]> {
    this.assertScope(target, GH_SCOPES.PULL_REQUESTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const query: Record<string, string> = {
      ...(filters.state ? { state: filters.state } : {}),
      ...(filters.base ? { base: filters.base } : {}),
      ...(filters.sort ? { sort: filters.sort } : {}),
      ...(filters.direction ? { direction: filters.direction } : {}),
    };
    const res = await this.deps.client.listPullRequests(target.token, repo.owner, repo.name, query);
    return res.data.map(normalizePullRequest);
  }

  async getPullRequest(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
  ): Promise<GitHubPullRequest> {
    this.assertScope(target, GH_SCOPES.PULL_REQUESTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.getPullRequest(target.token, repo.owner, repo.name, number);
    return normalizePullRequest(res.data as Record<string, unknown>);
  }

  async listChecks(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    ref: string,
  ): Promise<GitHubCheck[]> {
    this.assertScope(target, GH_SCOPES.CHECKS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.listCheckRuns(target.token, repo.owner, repo.name, ref);
    return res.data.map(normalizeCheck);
  }

  async listWorkflowRuns(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    filters: { branch?: string; event?: string; status?: string; created?: string },
  ): Promise<GitHubWorkflowRun[]> {
    this.assertScope(target, GH_SCOPES.ACTIONS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const query: Record<string, string> = {
      ...(filters.branch ? { branch: filters.branch } : {}),
      ...(filters.event ? { event: filters.event } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.created ? { created: filters.created } : {}),
    };
    const res = await this.deps.client.listWorkflowRuns(target.token, repo.owner, repo.name, query);
    return res.data.map(normalizeRun);
  }

  async getWorkflowRun(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    runId: number,
  ): Promise<GitHubWorkflowRun> {
    this.assertScope(target, GH_SCOPES.ACTIONS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.getWorkflowRun(target.token, repo.owner, repo.name, runId);
    return normalizeRun(res.data as Record<string, unknown>);
  }

  async listDeployments(principal: Principal, target: ResolvedConnection, repoRef: string): Promise<GitHubDeployment[]> {
    this.assertScope(target, GH_SCOPES.DEPLOYMENTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.listDeployments(target.token, repo.owner, repo.name);
    return res.data.map(normalizeDeployment);
  }

  async listReleases(principal: Principal, target: ResolvedConnection, repoRef: string): Promise<GitHubRelease[]> {
    this.assertScope(target, GH_SCOPES.CONTENTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const res = await this.deps.client.listReleases(target.token, repo.owner, repo.name);
    return res.data.map(normalizeRelease);
  }

  /** §31 — read a single text file. Path traversal rejected; oversized/binary refused. */
  async readFile(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    path: string,
    ref?: string,
  ): Promise<GitHubFile> {
    this.assertScope(target, GH_SCOPES.CONTENTS_READ);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const safePath = normalizeRepoPath(path);
    const res = await this.deps.client.getContent(target.token, repo.owner, repo.name, safePath, ref);
    const d = res.data as {
      type?: string;
      encoding?: string;
      content?: string;
      sha?: string;
      size?: number;
    };
    if (Array.isArray(res.data) || d.type !== "file") {
      throw Errors.validation(`'${safePath}' is not a file`);
    }
    if ((d.size ?? 0) > this.maxFileBytes) {
      throw Errors.capabilityNotSupported(`File '${safePath}' exceeds the ${this.maxFileBytes}-byte read limit`);
    }
    if (d.encoding !== "base64" || !d.content) {
      // GitHub returns encoding "none" for too-large blobs — never fabricate content.
      return {
        path: safePath,
        sha: d.sha ?? "",
        size: d.size ?? 0,
        encoding: "none",
        content: "",
        ...(ref ? { ref } : {}),
        truncated: true,
      };
    }
    const bytes = Buffer.from(d.content, "base64");
    if (bytes.includes(0)) {
      throw Errors.capabilityNotSupported(`File '${safePath}' appears to be binary and cannot be returned as text`);
    }
    return {
      path: safePath,
      sha: d.sha ?? "",
      size: d.size ?? bytes.byteLength,
      encoding: "utf-8",
      content: bytes.toString("utf8"),
      ...(ref ? { ref } : {}),
    };
  }

  // ── Mutations (independently verified) ─────────────────────────────────────

  /** §20 — create an issue, then independently read it back and compare. */
  async createIssue(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    input: { title: string; body?: string; labels?: string[]; assignees?: string[]; milestone?: number },
  ): Promise<{ issue: GitHubIssue; verification: { verified: boolean; verificationState: string } }> {
    this.assertScope(target, GH_SCOPES.ISSUES_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const body: Record<string, unknown> = {
      title: input.title,
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.labels ? { labels: input.labels } : {}),
      ...(input.assignees ? { assignees: input.assignees } : {}),
      ...(input.milestone !== undefined ? { milestone: input.milestone } : {}),
    };
    const res = await this.deps.client.createIssue(target.token, repo.owner, repo.name, body);
    const created = normalizeIssue(res.data as Record<string, unknown>);
    if (!created.number) throw Errors.remoteError("GitHub issue create did not return an issue number");
    const readBack = await this.getIssue(principal, target, repoRef, created.number);
    const verified = readBack.title === input.title && readBack.number === created.number;
    return {
      issue: readBack,
      verification: { verified, verificationState: verified ? "VERIFIED" : "FAILED" },
    };
  }

  /** §21 — update allowlisted issue fields with read-before/after verification. */
  async updateIssue(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
    fields: { title?: string; body?: string; state?: IssueState; labels?: string[]; assignees?: string[]; milestone?: number | null },
  ): Promise<{ issue: GitHubIssue; before: { state: string; title: string } }> {
    this.assertScope(target, GH_SCOPES.ISSUES_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const current = await this.getIssue(principal, target, repoRef, number); // read-before-write
    const body: Record<string, unknown> = {
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      ...(fields.body !== undefined ? { body: fields.body } : {}),
      ...(fields.state !== undefined ? { state: fields.state } : {}),
      ...(fields.labels !== undefined ? { labels: fields.labels } : {}),
      ...(fields.assignees !== undefined ? { assignees: fields.assignees } : {}),
      ...(fields.milestone !== undefined ? { milestone: fields.milestone } : {}),
    };
    if (Object.keys(body).length === 0) throw Errors.validation("No supported issue fields to update");
    await this.deps.client.updateIssue(target.token, repo.owner, repo.name, number, body);
    const readBack = await this.getIssue(principal, target, repoRef, number);
    return { issue: readBack, before: { state: current.state, title: current.title } };
  }

  /** §23 — open a pull request after validating head/base, then verify. */
  async createPullRequest(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    input: { title: string; head: string; base: string; body?: string; draft?: boolean },
  ): Promise<{ pullRequest: GitHubPullRequest; verification: { verified: boolean; verificationState: string } }> {
    this.assertScope(target, GH_SCOPES.PULL_REQUESTS_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const branches = await this.listBranches(principal, target, repoRef);
    const branchNames = new Set(branches.map((b) => b.name));
    if (!branchNames.has(input.base)) throw Errors.validation(`Base branch '${input.base}' does not exist`);
    if (!input.head.includes(":") && !branchNames.has(input.head)) {
      throw Errors.validation(`Head branch '${input.head}' does not exist`);
    }
    const body: Record<string, unknown> = {
      title: input.title,
      head: input.head,
      base: input.base,
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.draft !== undefined ? { draft: input.draft } : {}),
    };
    const res = await this.deps.client.createPullRequest(target.token, repo.owner, repo.name, body);
    const created = normalizePullRequest(res.data as Record<string, unknown>);
    if (!created.number) throw Errors.remoteError("GitHub PR create did not return a PR number");
    const readBack = await this.getPullRequest(principal, target, repoRef, created.number);
    const verified =
      readBack.title === input.title && readBack.baseRef === input.base && readBack.number === created.number;
    return {
      pullRequest: readBack,
      verification: { verified, verificationState: verified ? "VERIFIED" : "FAILED" },
    };
  }

  /** §24 — update allowlisted PR fields with read-before/after verification. */
  async updatePullRequest(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
    fields: { title?: string; body?: string; state?: IssueState; base?: string },
  ): Promise<{ pullRequest: GitHubPullRequest; before: { state: string; title: string } }> {
    this.assertScope(target, GH_SCOPES.PULL_REQUESTS_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const current = await this.getPullRequest(principal, target, repoRef, number);
    const body: Record<string, unknown> = {
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      ...(fields.body !== undefined ? { body: fields.body } : {}),
      ...(fields.state !== undefined ? { state: fields.state } : {}),
      ...(fields.base !== undefined ? { base: fields.base } : {}),
    };
    if (Object.keys(body).length === 0) throw Errors.validation("No supported PR fields to update");
    await this.deps.client.updatePullRequest(target.token, repo.owner, repo.name, number, body);
    const readBack = await this.getPullRequest(principal, target, repoRef, number);
    return { pullRequest: readBack, before: { state: current.state, title: current.title } };
  }

  /** §25 — merge a PR (HIGH risk). Approval is bound to the exact head SHA. */
  async mergePullRequest(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
    input: { mergeMethod?: MergeMethod; expectedHeadSha?: string },
  ): Promise<{
    pullRequest: GitHubPullRequest;
    merged: boolean;
    mergeSha?: string;
    verification: { verified: boolean; verificationState: string };
  }> {
    this.assertScope(target, GH_SCOPES.PULL_REQUESTS_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const current = await this.getPullRequest(principal, target, repoRef, number);
    if (current.state !== "open") {
      throw new AppError("CONFLICT", `PR #${number} is not open (state: ${current.state})`);
    }
    if (current.merged) {
      throw new AppError("CONFLICT", `PR #${number} is already merged`);
    }
    // Approval binding (§38): a changed head SHA invalidates the approval.
    if (input.expectedHeadSha && input.expectedHeadSha !== current.headSha) {
      throw new AppError(
        "CONFLICT",
        `PR #${number} head has changed since approval (expected ${input.expectedHeadSha}, found ${current.headSha})`,
      );
    }
    const method: MergeMethod = input.mergeMethod && MERGE_METHODS.includes(input.mergeMethod) ? input.mergeMethod : "merge";
    const body: Record<string, unknown> = { merge_method: method, sha: current.headSha };
    const res = await this.deps.client.mergePullRequest(target.token, repo.owner, repo.name, number, body);
    const merged = Boolean((res.data as { merged?: boolean }).merged);
    const mergeSha = (res.data as { sha?: string }).sha;
    // Independent verification (§40): re-read the PR; success response is NOT proof.
    const readBack = await this.getPullRequest(principal, target, repoRef, number);
    const verified = readBack.merged === true && Boolean(readBack.mergedAt);
    return {
      pullRequest: readBack,
      merged,
      ...(mergeSha ? { mergeSha } : {}),
      verification: { verified, verificationState: verified ? "VERIFIED" : "FAILED" },
    };
  }

  /**
   * §28 — re-run a workflow (HIGH risk). We NEVER claim workflow success: the result
   * is PENDING_VERIFICATION until the new run's final state is actually known.
   */
  async rerunWorkflow(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    runId: number,
  ): Promise<{
    runId: number;
    previousStatus: string;
    previousAttempt?: number;
    status: string;
    verificationState: string;
  }> {
    this.assertScope(target, GH_SCOPES.ACTIONS_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const before = await this.getWorkflowRun(principal, target, repoRef, runId);
    await this.deps.client.rerunWorkflow(target.token, repo.owner, repo.name, runId);
    const after = await this.getWorkflowRun(principal, target, repoRef, runId);
    return {
      runId,
      previousStatus: before.status,
      ...(before.runAttempt !== undefined ? { previousAttempt: before.runAttempt } : {}),
      status: after.status,
      verificationState: "PENDING_VERIFICATION",
    };
  }

  /** §32 — update a file. SHA conflict → CONFLICT; read-after-write verified. */
  async updateFile(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    input: { path: string; content: string; branch?: string; expectedSha: string; message: string },
  ): Promise<{
    path: string;
    newSha: string;
    commitSha?: string;
    sensitive: boolean;
    verification: { verified: boolean; verificationState: string };
  }> {
    this.assertScope(target, GH_SCOPES.CONTENTS_WRITE);
    const repo = await this.resolveRepo(principal, target, repoRef);
    const safePath = normalizeRepoPath(input.path);
    const sensitive = isSensitivePath(safePath);

    // Read-before-write: confirm the expected SHA still matches (§32). A blind
    // overwrite is never permitted.
    const current = await this.deps.client.getContent(target.token, repo.owner, repo.name, safePath, input.branch);
    const currentSha = (current.data as { sha?: string; type?: string }).sha;
    if ((current.data as { type?: string }).type !== "file" || Array.isArray(current.data)) {
      throw Errors.validation(`'${safePath}' is not a file`);
    }
    if (!currentSha || currentSha !== input.expectedSha) {
      throw new AppError(
        "CONFLICT",
        `File '${safePath}' has changed since it was read (expected ${input.expectedSha}, found ${currentSha ?? "none"})`,
      );
    }

    const body: Record<string, unknown> = {
      message: input.message,
      content: Buffer.from(input.content, "utf8").toString("base64"),
      sha: currentSha,
      ...(input.branch ? { branch: input.branch } : {}),
    };
    const res = await this.deps.client.putContent(target.token, repo.owner, repo.name, safePath, body);
    const out = res.data as { content?: { sha?: string }; commit?: { sha?: string } };
    const newSha = out.content?.sha ?? "";

    // Independent verification (§40): re-read; the new content SHA must differ.
    const readBack = await this.deps.client.getContent(target.token, repo.owner, repo.name, safePath, input.branch);
    const verifiedSha = (readBack.data as { sha?: string }).sha;
    const verified = Boolean(verifiedSha) && verifiedSha === newSha && verifiedSha !== input.expectedSha;
    return {
      path: safePath,
      newSha,
      ...(out.commit?.sha ? { commitSha: out.commit.sha } : {}),
      sensitive,
      verification: { verified, verificationState: verified ? "VERIFIED" : "FAILED" },
    };
  }

  // ── Independent verification (standalone §40) ──────────────────────────────

  async verifyIssueState(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
    expectedState: IssueState,
  ): Promise<{ verified: boolean; actual: string; verificationState: string }> {
    const issue = await this.getIssue(principal, target, repoRef, number);
    const verified = issue.state === expectedState;
    return { verified, actual: issue.state, verificationState: verified ? "VERIFIED" : "FAILED" };
  }

  async verifyPullRequestMerged(
    principal: Principal,
    target: ResolvedConnection,
    repoRef: string,
    number: number,
  ): Promise<{ verified: boolean; merged: boolean; verificationState: string }> {
    const pr = await this.getPullRequest(principal, target, repoRef, number);
    const verified = pr.merged === true && Boolean(pr.mergedAt);
    return { verified, merged: pr.merged, verificationState: verified ? "VERIFIED" : "FAILED" };
  }
}
