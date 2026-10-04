/**
 * Normalized GitHub DTOs (§14).
 *
 * Super MCP NEVER exposes raw GitHub API payloads as its contract. These are the
 * stable internal shapes; the client/service map GitHub's fields onto them and
 * keep the hierarchy (Account → Organization → Repository → Branch/Commit/Issue/
 * PR → Checks/Actions/Deployment/Release) explicit.
 */

/** A GitHub App installation account (§12). One connection == one installation. */
export interface GitHubAccount {
  /** The account (user/org) numeric id. */
  readonly id: number;
  readonly login: string;
  /** "Organization" | "User". */
  readonly type: string;
  /** The GitHub App installation id this account is reached through. */
  readonly installationId: number;
  /** "all" | "selected". */
  readonly repositorySelection?: string;
  /** Mapped capability scopes derived from the installation permissions. */
  readonly scopes?: readonly string[];
}

/** An organization accessible through the installation (§13). */
export interface GitHubOrganization {
  readonly id: number;
  readonly login: string;
  readonly description?: string;
}

/** Canonical repository identity (§14). */
export interface GitHubRepository {
  readonly id: number;
  readonly nodeId: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly private: boolean;
  readonly archived: boolean;
  readonly visibility?: string;
  readonly htmlUrl?: string;
}

export interface GitHubBranch {
  readonly name: string;
  readonly protected: boolean;
  readonly sha: string;
}

export interface GitHubCommit {
  readonly sha: string;
  readonly message: string;
  readonly author?: string;
  readonly authoredAt?: string;
  readonly url?: string;
}

export interface GitHubIssue {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  readonly body?: string;
  readonly state: string;
  readonly author?: string;
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
  readonly milestone?: string;
  readonly commentsCount?: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly closedAt?: string;
  readonly url?: string;
  /** True when GitHub returned this issue as a pull request (never mutated here). */
  readonly isPullRequest?: boolean;
}

export interface GitHubPullRequest {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  readonly body?: string;
  readonly state: string;
  readonly draft: boolean;
  readonly merged: boolean;
  readonly mergedAt?: string;
  readonly mergeable?: boolean | null;
  readonly mergeableState?: string;
  readonly author?: string;
  readonly headRef: string;
  readonly headSha: string;
  readonly baseRef: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly url?: string;
}

export interface GitHubCheck {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly url?: string;
  readonly sha?: string;
}

export interface GitHubWorkflowRun {
  readonly id: number;
  readonly name?: string;
  readonly workflowId?: number;
  readonly status: string;
  readonly conclusion?: string;
  readonly event?: string;
  readonly headBranch?: string;
  readonly headSha?: string;
  readonly runNumber?: number;
  readonly runAttempt?: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly url?: string;
}

export interface GitHubDeployment {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly environment: string;
  readonly task?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly url?: string;
}

export interface GitHubRelease {
  readonly id: number;
  readonly tagName: string;
  readonly name?: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly createdAt?: string;
  readonly publishedAt?: string;
  readonly url?: string;
}

export interface GitHubFile {
  readonly path: string;
  readonly sha: string;
  readonly size: number;
  readonly encoding: string;
  readonly content: string;
  readonly ref?: string;
  readonly commitSha?: string;
  /** True when the file was too large / binary to return safely (§31). */
  readonly truncated?: boolean;
}

export type VerificationState = "VERIFIED" | "PENDING_VERIFICATION" | "FAILED";

/** The outcome of a verified mutation (§40). */
export interface GitHubMutationResult {
  readonly target: string;
  readonly operation: string;
  readonly verified: boolean;
  readonly verificationState: VerificationState;
}

/** Issue/PR states that mutation tools accept. */
export const ISSUE_STATES = ["open", "closed"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export const PR_STATES = ["open", "closed"] as const;
export type PullRequestState = (typeof PR_STATES)[number];

/** Allowlisted PR merge methods (§25). No force-merge exists. */
export const MERGE_METHODS = ["merge", "squash", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];
