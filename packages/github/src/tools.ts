import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ExecutionContext,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { GITHUB_PROVIDER_ID, GH_SCOPES } from "./scopes.js";
import { ISSUE_STATES, MERGE_METHODS, PR_STATES, type IssueState, type MergeMethod } from "./types.js";
import type { GitHubSelector, GitHubService } from "./service.js";

const selectorShape = {
  connectionId: z.string().min(1).optional(),
};

function selectorFrom(input: ToolInput): GitHubSelector {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId : undefined;
  return { ...(connectionId ? { connectionId } : {}) };
}

function repoOf(input: ToolInput): string {
  return String(input.repository);
}

function strOpt(input: ToolInput, key: string): string | undefined {
  return typeof input[key] === "string" ? (input[key] as string) : undefined;
}

function strArrOpt(input: ToolInput, key: string): string[] | undefined {
  return Array.isArray(input[key]) ? (input[key] as unknown[]).filter((x): x is string => typeof x === "string") : undefined;
}

/**
 * The GitHub Developer Operations tool catalog (§15–§34, §53).
 *
 * Every tool is code-backed and routes exclusively through the shared ToolExecutor
 * pipeline (§52, §54). Reads are READ-risk; issue/PR create/update are MEDIUM;
 * PR merge, Actions rerun, and file update are HIGH-risk, approval-gated, and
 * independently verified. There is NO `github.request` / `github.graphql` /
 * raw-payload / arbitrary-endpoint tool (§7).
 */
export function createGitHubTools(service: GitHubService): ToolDefinition[] {
  const base = {
    category: ToolCategory.GITHUB,
    providerId: GITHUB_PROVIDER_ID,
    requiresConnection: GITHUB_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
  } as const;

  const read = {
    ...base,
    riskLevel: ToolRiskLevel.READ,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
  } as const;

  const mediumCreate = {
    ...base,
    riskLevel: ToolRiskLevel.MEDIUM,
    requiresApproval: false,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
  } as const;

  const mediumUpdate = { ...mediumCreate, isIdempotent: true } as const;

  const highMutation = {
    ...base,
    riskLevel: ToolRiskLevel.HIGH,
    requiresApproval: true,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
  } as const;

  const repoInput = { ...selectorShape, repository: z.string().min(1) };

  // ── Connection / discovery ─────────────────────────────────────────────────
  const connectionTest: ToolDefinition = {
    ...read,
    id: "github.connection.test",
    name: "Test GitHub connection",
    description: "Verify the GitHub App installation with a real authorized API call; returns identity, capabilities, API version.",
    inputSchema: z.object(selectorShape),
    permissions: ["github.connection.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: (input, ctx) => service.testConnection(ctx.principal, selectorFrom(input)),
  };

  const accountsList: ToolDefinition = {
    ...read,
    id: "github.accounts.list",
    name: "List GitHub accounts",
    description: "List the accounts/installations accessible to this organization's GitHub connections.",
    inputSchema: z.object(selectorShape),
    permissions: ["github.accounts.read"],
    handler: (input, ctx) => service.listGitHubAccounts(ctx.principal, strOpt(input, "connectionId")),
  };

  const organizationsList: ToolDefinition = {
    ...read,
    id: "github.organizations.list",
    name: "List GitHub organizations",
    description: "List organizations reachable through the resolved GitHub connection (never silently chosen).",
    inputSchema: z.object(selectorShape),
    permissions: ["github.organizations.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: (input, ctx) => service.listOrganizations(ctx.principal, selectorFrom(input)),
  };

  // ── Repositories / branches / commits ──────────────────────────────────────
  const repositoriesList: ToolDefinition = {
    ...read,
    id: "github.repositories.list",
    name: "List repositories",
    description: "List repositories the installation can access, with bounded filters (visibility/archived/search).",
    inputSchema: z.object({
      ...selectorShape,
      visibility: z.enum(["all", "public", "private"]).optional(),
      archived: z.boolean().optional(),
      search: z.string().max(100).optional(),
    }),
    permissions: ["github.repositories.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listRepositories(ctx.principal, target, {
        ...(strOpt(input, "visibility") ? { visibility: strOpt(input, "visibility") } : {}),
        ...(typeof input.archived === "boolean" ? { archived: input.archived } : {}),
        ...(strOpt(input, "search") ? { search: strOpt(input, "search") } : {}),
      });
    },
  };

  const repositoryGet: ToolDefinition = {
    ...read,
    id: "github.repository.get",
    name: "Get a repository",
    description: "Resolve and return one repository (owner/repo, id, or URL) from the accessible set.",
    inputSchema: z.object(repoInput),
    permissions: ["github.repository.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getRepository(ctx.principal, target, repoOf(input));
    },
  };

  const branchesList: ToolDefinition = {
    ...read,
    id: "github.branches.list",
    name: "List branches",
    description: "List branches for a repository (bounded pagination).",
    inputSchema: z.object(repoInput),
    permissions: ["github.branches.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listBranches(ctx.principal, target, repoOf(input));
    },
  };

  const commitsList: ToolDefinition = {
    ...read,
    id: "github.commits.list",
    name: "List commits",
    description: "List commits for a repository with explicit filters (branch/author/path/since/until).",
    inputSchema: z.object({
      ...repoInput,
      branch: z.string().min(1).optional(),
      author: z.string().min(1).optional(),
      path: z.string().min(1).optional(),
      since: z.string().min(1).optional(),
      until: z.string().min(1).optional(),
    }),
    permissions: ["github.commits.read"],
    scopes: [GH_SCOPES.CONTENTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listCommits(ctx.principal, target, repoOf(input), {
        ...(strOpt(input, "branch") ? { sha: strOpt(input, "branch") } : {}),
        ...(strOpt(input, "author") ? { author: strOpt(input, "author") } : {}),
        ...(strOpt(input, "path") ? { path: strOpt(input, "path") } : {}),
        ...(strOpt(input, "since") ? { since: strOpt(input, "since") } : {}),
        ...(strOpt(input, "until") ? { until: strOpt(input, "until") } : {}),
      });
    },
  };

  // ── Issues ───────────────────────────────────────────────────────────────────
  const issuesList: ToolDefinition = {
    ...read,
    id: "github.issues.list",
    name: "List issues",
    description: "List repository issues with explicit filters (state/labels/assignee/milestone/sort/direction).",
    inputSchema: z.object({
      ...repoInput,
      state: z.enum(["open", "closed", "all"]).optional(),
      labels: z.string().max(200).optional(),
      assignee: z.string().min(1).optional(),
      milestone: z.string().min(1).optional(),
      sort: z.enum(["created", "updated", "comments"]).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
    }),
    permissions: ["github.issues.read"],
    scopes: [GH_SCOPES.ISSUES_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listIssues(ctx.principal, target, repoOf(input), {
        ...(strOpt(input, "state") ? { state: strOpt(input, "state") } : {}),
        ...(strOpt(input, "labels") ? { labels: strOpt(input, "labels") } : {}),
        ...(strOpt(input, "assignee") ? { assignee: strOpt(input, "assignee") } : {}),
        ...(strOpt(input, "milestone") ? { milestone: strOpt(input, "milestone") } : {}),
        ...(strOpt(input, "sort") ? { sort: strOpt(input, "sort") } : {}),
        ...(strOpt(input, "direction") ? { direction: strOpt(input, "direction") } : {}),
      });
    },
  };

  const issueGet: ToolDefinition = {
    ...read,
    id: "github.issue.get",
    name: "Get an issue",
    description: "Return one issue by number for a repository.",
    inputSchema: z.object({ ...repoInput, number: z.number().int().positive() }),
    permissions: ["github.issues.read"],
    scopes: [GH_SCOPES.ISSUES_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getIssue(ctx.principal, target, repoOf(input), Number(input.number));
    },
  };

  const issueCreate: ToolDefinition = {
    ...mediumCreate,
    id: "github.issue.create",
    name: "Create an issue",
    description: "Create an issue, then independently read it back and verify (§20).",
    inputSchema: z.object({
      ...repoInput,
      title: z.string().min(1).max(256),
      body: z.string().max(65_536).optional(),
      labels: z.array(z.string().min(1)).max(20).optional(),
      assignees: z.array(z.string().min(1)).max(10).optional(),
      milestone: z.number().int().positive().optional(),
    }),
    permissions: ["github.issues.write"],
    scopes: [GH_SCOPES.ISSUES_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.createIssue(ctx.principal, target, repoOf(input), {
        title: String(input.title),
        ...(strOpt(input, "body") ? { body: strOpt(input, "body") } : {}),
        ...(strArrOpt(input, "labels") ? { labels: strArrOpt(input, "labels") } : {}),
        ...(strArrOpt(input, "assignees") ? { assignees: strArrOpt(input, "assignees") } : {}),
        ...(typeof input.milestone === "number" ? { milestone: input.milestone } : {}),
      });
    },
    verify: async (input: ToolInput, output: unknown, ctx: ExecutionContext) => {
      const number = (output as { issue?: { number?: number } })?.issue?.number;
      if (typeof number !== "number") return false;
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const issue = await service.getIssue(ctx.principal, target, repoOf(input), number);
      return issue.title === String(input.title);
    },
  };

  const issueUpdate: ToolDefinition = {
    ...mediumUpdate,
    id: "github.issue.update",
    name: "Update an issue",
    description: "Update allowlisted issue fields (title/body/state/labels/assignees/milestone) with read-after-write verification (§21).",
    inputSchema: z.object({
      ...repoInput,
      number: z.number().int().positive(),
      title: z.string().min(1).max(256).optional(),
      body: z.string().max(65_536).optional(),
      state: z.enum(ISSUE_STATES).optional(),
      labels: z.array(z.string().min(1)).max(20).optional(),
      assignees: z.array(z.string().min(1)).max(10).optional(),
      milestone: z.number().int().positive().nullable().optional(),
    }),
    permissions: ["github.issues.write"],
    scopes: [GH_SCOPES.ISSUES_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateIssue(ctx.principal, target, repoOf(input), Number(input.number), {
        ...(strOpt(input, "title") ? { title: strOpt(input, "title") } : {}),
        ...(strOpt(input, "body") ? { body: strOpt(input, "body") } : {}),
        ...(strOpt(input, "state") ? { state: strOpt(input, "state") as IssueState } : {}),
        ...(strArrOpt(input, "labels") ? { labels: strArrOpt(input, "labels") } : {}),
        ...(strArrOpt(input, "assignees") ? { assignees: strArrOpt(input, "assignees") } : {}),
        ...(input.milestone === null || typeof input.milestone === "number"
          ? { milestone: input.milestone as number | null }
          : {}),
      });
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const issue = await service.getIssue(ctx.principal, target, repoOf(input), Number(input.number));
      const wantState = strOpt(input, "state");
      const wantTitle = strOpt(input, "title");
      if (wantState && issue.state !== wantState) return false;
      if (wantTitle && issue.title !== wantTitle) return false;
      return true;
    },
  };

  // ── Pull requests ──────────────────────────────────────────────────────────
  const pullRequestsList: ToolDefinition = {
    ...read,
    id: "github.pull-requests.list",
    name: "List pull requests",
    description: "List pull requests with explicit filters (state/base/sort/direction).",
    inputSchema: z.object({
      ...repoInput,
      state: z.enum(["open", "closed", "all"]).optional(),
      base: z.string().min(1).optional(),
      sort: z.enum(["created", "updated", "popularity"]).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
    }),
    permissions: ["github.pull_requests.read"],
    scopes: [GH_SCOPES.PULL_REQUESTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listPullRequests(ctx.principal, target, repoOf(input), {
        ...(strOpt(input, "state") ? { state: strOpt(input, "state") } : {}),
        ...(strOpt(input, "base") ? { base: strOpt(input, "base") } : {}),
        ...(strOpt(input, "sort") ? { sort: strOpt(input, "sort") } : {}),
        ...(strOpt(input, "direction") ? { direction: strOpt(input, "direction") } : {}),
      });
    },
  };

  const pullRequestGet: ToolDefinition = {
    ...read,
    id: "github.pull-request.get",
    name: "Get a pull request",
    description: "Return one pull request by number (includes head SHA + mergeability).",
    inputSchema: z.object({ ...repoInput, number: z.number().int().positive() }),
    permissions: ["github.pull_requests.read"],
    scopes: [GH_SCOPES.PULL_REQUESTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getPullRequest(ctx.principal, target, repoOf(input), Number(input.number));
    },
  };

  const pullRequestCreate: ToolDefinition = {
    ...mediumCreate,
    id: "github.pull-request.create",
    name: "Create a pull request",
    description: "Open a PR after validating head/base, then independently verify (§23).",
    inputSchema: z.object({
      ...repoInput,
      title: z.string().min(1).max(256),
      head: z.string().min(1),
      base: z.string().min(1),
      body: z.string().max(65_536).optional(),
      draft: z.boolean().optional(),
    }),
    permissions: ["github.pull_requests.write"],
    scopes: [GH_SCOPES.PULL_REQUESTS_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.createPullRequest(ctx.principal, target, repoOf(input), {
        title: String(input.title),
        head: String(input.head),
        base: String(input.base),
        ...(strOpt(input, "body") ? { body: strOpt(input, "body") } : {}),
        ...(typeof input.draft === "boolean" ? { draft: input.draft } : {}),
      });
    },
    verify: async (input: ToolInput, output: unknown, ctx: ExecutionContext) => {
      const number = (output as { pullRequest?: { number?: number } })?.pullRequest?.number;
      if (typeof number !== "number") return false;
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const pr = await service.getPullRequest(ctx.principal, target, repoOf(input), number);
      return pr.title === String(input.title) && pr.baseRef === String(input.base);
    },
  };

  const pullRequestUpdate: ToolDefinition = {
    ...mediumUpdate,
    id: "github.pull-request.update",
    name: "Update a pull request",
    description: "Update allowlisted PR fields (title/body/state/base) with read-after-write verification (§24).",
    inputSchema: z.object({
      ...repoInput,
      number: z.number().int().positive(),
      title: z.string().min(1).max(256).optional(),
      body: z.string().max(65_536).optional(),
      state: z.enum(PR_STATES).optional(),
      base: z.string().min(1).optional(),
    }),
    permissions: ["github.pull_requests.write"],
    scopes: [GH_SCOPES.PULL_REQUESTS_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updatePullRequest(ctx.principal, target, repoOf(input), Number(input.number), {
        ...(strOpt(input, "title") ? { title: strOpt(input, "title") } : {}),
        ...(strOpt(input, "body") ? { body: strOpt(input, "body") } : {}),
        ...(strOpt(input, "state") ? { state: strOpt(input, "state") as IssueState } : {}),
        ...(strOpt(input, "base") ? { base: strOpt(input, "base") } : {}),
      });
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const pr = await service.getPullRequest(ctx.principal, target, repoOf(input), Number(input.number));
      const wantState = strOpt(input, "state");
      const wantTitle = strOpt(input, "title");
      if (wantState && pr.state !== wantState) return false;
      if (wantTitle && pr.title !== wantTitle) return false;
      return true;
    },
  };

  const pullRequestMerge: ToolDefinition = {
    ...highMutation,
    id: "github.pull-request.merge",
    name: "Merge a pull request",
    description:
      "Merge ONE open PR (HIGH risk). Approval-gated; approval binds the exact head SHA; independently verifies merged=true. Never force-merges or bypasses branch protection (§25).",
    inputSchema: z.object({
      ...repoInput,
      number: z.number().int().positive(),
      mergeMethod: z.enum(MERGE_METHODS).optional(),
      expectedHeadSha: z.string().min(1).optional(),
    }),
    permissions: ["github.pull_requests.merge"],
    scopes: [GH_SCOPES.PULL_REQUESTS_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.mergePullRequest(ctx.principal, target, repoOf(input), Number(input.number), {
        ...(strOpt(input, "mergeMethod") ? { mergeMethod: strOpt(input, "mergeMethod") as MergeMethod } : {}),
        ...(strOpt(input, "expectedHeadSha") ? { expectedHeadSha: strOpt(input, "expectedHeadSha") } : {}),
      });
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyPullRequestMerged(
        ctx.principal,
        target,
        repoOf(input),
        Number(input.number),
      );
      return verified;
    },
  };

  // ── Checks / Actions ───────────────────────────────────────────────────────
  const checksList: ToolDefinition = {
    ...read,
    id: "github.checks.list",
    name: "List checks",
    description: "List check runs for a commit ref (bounded pagination).",
    inputSchema: z.object({ ...repoInput, ref: z.string().min(1) }),
    permissions: ["github.checks.read"],
    scopes: [GH_SCOPES.CHECKS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listChecks(ctx.principal, target, repoOf(input), String(input.ref));
    },
  };

  const actionsRunsList: ToolDefinition = {
    ...read,
    id: "github.actions.runs.list",
    name: "List workflow runs",
    description: "List GitHub Actions workflow runs with bounded filters (branch/event/status/created).",
    inputSchema: z.object({
      ...repoInput,
      branch: z.string().min(1).optional(),
      event: z.string().min(1).optional(),
      status: z.string().min(1).optional(),
      created: z.string().min(1).optional(),
    }),
    permissions: ["github.actions.read"],
    scopes: [GH_SCOPES.ACTIONS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listWorkflowRuns(ctx.principal, target, repoOf(input), {
        ...(strOpt(input, "branch") ? { branch: strOpt(input, "branch") } : {}),
        ...(strOpt(input, "event") ? { event: strOpt(input, "event") } : {}),
        ...(strOpt(input, "status") ? { status: strOpt(input, "status") } : {}),
        ...(strOpt(input, "created") ? { created: strOpt(input, "created") } : {}),
      });
    },
  };

  const actionsRunGet: ToolDefinition = {
    ...read,
    id: "github.actions.run.get",
    name: "Get a workflow run",
    description: "Return one GitHub Actions workflow run by id.",
    inputSchema: z.object({ ...repoInput, runId: z.number().int().positive() }),
    permissions: ["github.actions.read"],
    scopes: [GH_SCOPES.ACTIONS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getWorkflowRun(ctx.principal, target, repoOf(input), Number(input.runId));
    },
  };

  const actionsRunRerun: ToolDefinition = {
    ...highMutation,
    id: "github.actions.run.rerun",
    name: "Re-run a workflow",
    description:
      "Re-run ONE GitHub Actions workflow run (HIGH risk — workflows can deploy/publish). Approval-gated; returns PENDING_VERIFICATION, never claims success (§28).",
    inputSchema: z.object({ ...repoInput, runId: z.number().int().positive() }),
    permissions: ["github.actions.rerun"],
    scopes: [GH_SCOPES.ACTIONS_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.rerunWorkflow(ctx.principal, target, repoOf(input), Number(input.runId));
    },
    verify: async (input: ToolInput, output: unknown, ctx: ExecutionContext) => {
      // Verify the rerun TOOK EFFECT (run is active again / attempt advanced); we do
      // not — and must not — assert eventual workflow success here (§28, §40).
      const prevAttempt = (output as { previousAttempt?: number })?.previousAttempt;
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const run = await service.getWorkflowRun(ctx.principal, target, repoOf(input), Number(input.runId));
      const active = ["queued", "in_progress", "requested", "pending", "waiting"].includes(run.status);
      const advanced = typeof prevAttempt === "number" && typeof run.runAttempt === "number" && run.runAttempt > prevAttempt;
      return active || advanced;
    },
  };

  // ── Deployments / Releases (read-only, §29, §30) ───────────────────────────
  const deploymentsList: ToolDefinition = {
    ...read,
    id: "github.deployments.list",
    name: "List deployments",
    description: "List deployments for a repository (READ ONLY — Phase 12 never triggers deployments, §29).",
    inputSchema: z.object(repoInput),
    permissions: ["github.deployments.read"],
    scopes: [GH_SCOPES.DEPLOYMENTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listDeployments(ctx.principal, target, repoOf(input));
    },
  };

  const releasesList: ToolDefinition = {
    ...read,
    id: "github.releases.list",
    name: "List releases",
    description: "List releases for a repository (read-only).",
    inputSchema: z.object(repoInput),
    permissions: ["github.releases.read"],
    scopes: [GH_SCOPES.CONTENTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listReleases(ctx.principal, target, repoOf(input));
    },
  };

  // ── Files ────────────────────────────────────────────────────────────────────
  const fileRead: ToolDefinition = {
    ...read,
    id: "github.file.read",
    name: "Read a file",
    description: "Read a single text file at a path/ref. Rejects traversal; refuses oversized/binary content (§31).",
    inputSchema: z.object({ ...repoInput, path: z.string().min(1), ref: z.string().min(1).optional() }),
    permissions: ["github.files.read"],
    scopes: [GH_SCOPES.CONTENTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.readFile(ctx.principal, target, repoOf(input), String(input.path), strOpt(input, "ref"));
    },
  };

  const fileUpdate: ToolDefinition = {
    ...highMutation,
    id: "github.file.update",
    name: "Update a file",
    description:
      "Update ONE file with a required expectedSha (no blind overwrite → CONFLICT). HIGH risk, approval-gated; sensitive CI/infra paths flagged; independently verified (§32, §33).",
    inputSchema: z.object({
      ...repoInput,
      path: z.string().min(1),
      content: z.string(),
      branch: z.string().min(1).optional(),
      expectedSha: z.string().min(1),
      commitMessage: z.string().min(1).max(1024),
    }),
    permissions: ["github.files.write"],
    scopes: [GH_SCOPES.CONTENTS_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateFile(ctx.principal, target, repoOf(input), {
        path: String(input.path),
        content: String(input.content),
        ...(strOpt(input, "branch") ? { branch: strOpt(input, "branch") } : {}),
        expectedSha: String(input.expectedSha),
        message: String(input.commitMessage),
      });
    },
    verify: async (input: ToolInput, output: unknown, ctx: ExecutionContext) => {
      const newSha = (output as { newSha?: string })?.newSha;
      if (!newSha || newSha === String(input.expectedSha)) return false;
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const file = await service.readFile(ctx.principal, target, repoOf(input), String(input.path), strOpt(input, "branch"));
      return file.sha === newSha;
    },
  };

  // ── Standalone verification ────────────────────────────────────────────────
  const mutationVerify: ToolDefinition = {
    ...read,
    id: "github.mutation.verify",
    name: "Verify a GitHub mutation",
    description: "Independently confirm a prior mutation's end-state by re-reading live state.",
    inputSchema: z.object({
      ...repoInput,
      kind: z.enum(["issue_state", "pull_request_merged"]),
      number: z.number().int().positive(),
      expectedState: z.enum(ISSUE_STATES).optional(),
    }),
    permissions: ["github.pull_requests.read"],
    scopes: [GH_SCOPES.METADATA_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      if (input.kind === "issue_state") {
        if (!strOpt(input, "expectedState")) return { verified: false, error: "expectedState required" };
        return service.verifyIssueState(
          ctx.principal,
          target,
          repoOf(input),
          Number(input.number),
          strOpt(input, "expectedState") as IssueState,
        );
      }
      return service.verifyPullRequestMerged(ctx.principal, target, repoOf(input), Number(input.number));
    },
  };

  return [
    connectionTest,
    accountsList,
    organizationsList,
    repositoriesList,
    repositoryGet,
    branchesList,
    commitsList,
    issuesList,
    issueGet,
    issueCreate,
    issueUpdate,
    pullRequestsList,
    pullRequestGet,
    pullRequestCreate,
    pullRequestUpdate,
    pullRequestMerge,
    checksList,
    actionsRunsList,
    actionsRunGet,
    actionsRunRerun,
    deploymentsList,
    releasesList,
    fileRead,
    fileUpdate,
    mutationVerify,
  ];
}
