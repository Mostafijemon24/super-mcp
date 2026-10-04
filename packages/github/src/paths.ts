import { Errors } from "@super-mcp/core";

/**
 * Repository file-path safety (§31) and sensitive-path classification (§33).
 *
 * `normalizeRepoPath` rejects absolute paths and `..` traversal before any API
 * call. `isSensitivePath` flags CI/CD + infrastructure + dependency-lock files
 * that warrant elevated-risk handling; the decision is surfaced to the centralized
 * policy/approval layer (never hard-coded "allow/deny" inside the file tool).
 */

/** Normalize + validate a repository-relative path. Throws on traversal (§31). */
export function normalizeRepoPath(input: string): string {
  const raw = input.trim();
  if (raw.length === 0) throw Errors.validation("File path is required");
  if (raw.length > 1024) throw Errors.validation("File path is too long");
  // No absolute paths, no Windows drive paths, no NUL bytes.
  if (raw.startsWith("/") || /^[A-Za-z]:/u.test(raw) || raw.includes("\0")) {
    throw Errors.validation(`Unsafe file path '${input}'`);
  }
  const segments: string[] = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      throw Errors.validation(`Path traversal is not allowed in '${input}'`);
    }
    segments.push(seg);
  }
  if (segments.length === 0) throw Errors.validation(`Invalid file path '${input}'`);
  return segments.join("/");
}

/** Glob-ish matchers for elevated-risk paths (§33). */
const SENSITIVE_MATCHERS: ReadonlyArray<(p: string) => boolean> = [
  (p) => p.startsWith(".github/workflows/"),
  (p) => /(^|\/)Dockerfile$/u.test(p),
  (p) => /(^|\/)docker-compose[^/]*\.ya?ml$/u.test(p),
  (p) => p.startsWith("terraform/") || p.endsWith(".tf") || p.endsWith(".tfvars"),
  (p) => p.startsWith("k8s/") || p.startsWith("kubernetes/"),
  (p) => p.startsWith("helm/") || p.endsWith("Chart.yaml") || p.endsWith("values.yaml"),
  (p) => /(^|\/)package\.json$/u.test(p),
  (p) => /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock)$/u.test(p),
  (p) => /(^|\/)\.env($|\.)/u.test(p),
  (p) => p.startsWith("deploy/") || p.startsWith("deployment/") || p.startsWith("infra/") || p.startsWith("infrastructure/"),
];

/** True when a path is CI/CD, infrastructure, secrets, or a dependency lock (§33). */
export function isSensitivePath(path: string): boolean {
  const p = normalizeRepoPath(path);
  return SENSITIVE_MATCHERS.some((m) => m(p));
}
