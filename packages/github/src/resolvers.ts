import { Errors } from "@super-mcp/core";
import type { GitHubRepository } from "./types.js";

/**
 * Repository + reference resolution (§14, §51).
 *
 * A repository reference supplied by the AI is NEVER trusted on format alone — it
 * is resolved against the connection's accessible repository set. Ambiguity (a
 * bare name matching several owners) → REQUIRES_INPUT; an inaccessible/unknown
 * repository → NOT_FOUND (no existence leak). The AI never silently picks one.
 */

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/u;
const ID_RE = /^\d{1,19}$/u;

export function normalizeRepository(raw: Record<string, unknown>): GitHubRepository {
  const owner = (raw.owner as { login?: string } | undefined)?.login ?? "";
  const fullName = String(raw.full_name ?? (owner ? `${owner}/${String(raw.name ?? "")}` : String(raw.name ?? "")));
  return {
    id: Number(raw.id ?? 0),
    nodeId: String(raw.node_id ?? ""),
    owner,
    name: String(raw.name ?? ""),
    fullName,
    defaultBranch: String(raw.default_branch ?? "main"),
    private: Boolean(raw.private),
    archived: Boolean(raw.archived),
    ...(raw.visibility ? { visibility: String(raw.visibility) } : {}),
    ...(raw.html_url ? { htmlUrl: String(raw.html_url) } : {}),
  };
}

export function parseRepositories(data: unknown): GitHubRepository[] {
  const rows = Array.isArray(data) ? data : [];
  const out: GitHubRepository[] = [];
  for (const row of rows) {
    if (row && typeof row === "object") out.push(normalizeRepository(row as Record<string, unknown>));
  }
  return out;
}

export type RepoReference =
  | { readonly kind: "name"; readonly owner: string; readonly name: string }
  | { readonly kind: "bare"; readonly name: string }
  | { readonly kind: "id"; readonly id: number };

/**
 * Parse a safe repository reference (§14): `owner/repo`, a bare `repo`, a numeric
 * repositoryId, or an `https://github.com/owner/repo` URL. A URL is NEVER treated
 * as an arbitrary HTTP target — only its owner/name path segments are extracted.
 */
export function parseRepoReference(input: string): RepoReference {
  const raw = input.trim();
  if (raw.length === 0) throw Errors.validation("Repository reference is required");

  if (ID_RE.test(raw)) return { kind: "id", id: Number(raw) };

  let candidate = raw;
  if (/^https?:\/\//iu.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw Errors.validation(`Invalid repository URL '${input}'`);
    }
    if (url.hostname.toLowerCase() !== "github.com") {
      throw Errors.validation("Only github.com repository URLs are accepted");
    }
    const parts = url.pathname.replace(/^\/+/u, "").replace(/\.git$/u, "").split("/");
    if (parts.length < 2) throw Errors.validation(`Repository URL '${input}' is missing owner/name`);
    candidate = `${parts[0]}/${parts[1]}`;
  }

  if (candidate.includes("/")) {
    const [owner, name, ...rest] = candidate.split("/");
    if (rest.length > 0 || !owner || !name) throw Errors.validation(`Invalid repository reference '${input}'`);
    if (!OWNER_RE.test(owner)) throw Errors.validation(`Malformed owner in '${input}'`);
    if (!REPO_RE.test(name)) throw Errors.validation(`Malformed repository name in '${input}'`);
    return { kind: "name", owner, name };
  }

  if (!REPO_RE.test(candidate)) throw Errors.validation(`Malformed repository reference '${input}'`);
  return { kind: "bare", name: candidate };
}

export const GitHubRepositoryResolver = {
  /**
   * Resolve a reference against the accessible set. Exact owner/name or id must
   * exist in the set (NOT_FOUND otherwise). A bare name matching multiple owners →
   * REQUIRES_INPUT; matching exactly one → that repository.
   */
  resolveTarget(repos: readonly GitHubRepository[], ref: RepoReference): GitHubRepository {
    if (ref.kind === "id") {
      const found = repos.find((r) => r.id === ref.id);
      if (!found) throw Errors.notFound(`Repository '${ref.id}' is not accessible to this connection`);
      return found;
    }
    if (ref.kind === "name") {
      const found = repos.find(
        (r) => r.owner.toLowerCase() === ref.owner.toLowerCase() && r.name.toLowerCase() === ref.name.toLowerCase(),
      );
      if (!found) throw Errors.notFound(`Repository '${ref.owner}/${ref.name}' is not accessible to this connection`);
      return found;
    }
    const matches = repos.filter((r) => r.name.toLowerCase() === ref.name.toLowerCase());
    if (matches.length === 0) throw Errors.notFound(`No accessible repository named '${ref.name}'`);
    if (matches.length > 1) {
      throw Errors.requiresInput(`Multiple accessible repositories named '${ref.name}'; specify owner/repo`, {
        repositories: matches.map((r) => ({ repositoryId: r.id, fullName: r.fullName })),
      });
    }
    return matches[0]!;
  },
};
