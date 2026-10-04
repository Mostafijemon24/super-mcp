import { describe, expect, it } from "vitest";
import { GitHubRepositoryResolver, parseRepoReference } from "./resolvers.js";
import type { GitHubRepository } from "./types.js";

function repo(owner: string, name: string, id: number): GitHubRepository {
  return {
    id,
    nodeId: `n${id}`,
    owner,
    name,
    fullName: `${owner}/${name}`,
    defaultBranch: "main",
    private: true,
    archived: false,
  };
}

describe("parseRepoReference", () => {
  it("parses owner/repo", () => {
    expect(parseRepoReference("acme/widgets")).toEqual({ kind: "name", owner: "acme", name: "widgets" });
  });
  it("parses a numeric id", () => {
    expect(parseRepoReference("12345")).toEqual({ kind: "id", id: 12345 });
  });
  it("parses a bare name", () => {
    expect(parseRepoReference("widgets")).toEqual({ kind: "bare", name: "widgets" });
  });
  it("parses a github.com URL (owner/name only)", () => {
    expect(parseRepoReference("https://github.com/acme/widgets.git")).toEqual({
      kind: "name",
      owner: "acme",
      name: "widgets",
    });
  });
  it("rejects a non-github URL (never an arbitrary HTTP target)", () => {
    expect(() => parseRepoReference("https://evil.example.com/a/b")).toThrow(/github\.com/u);
  });
  it("rejects malformed refs", () => {
    expect(() => parseRepoReference("a/b/c")).toThrow();
    expect(() => parseRepoReference("bad owner/x")).toThrow();
  });
});

describe("GitHubRepositoryResolver.resolveTarget", () => {
  const repos = [repo("acme", "widgets", 1), repo("other", "widgets", 2), repo("acme", "gadgets", 3)];

  it("resolves exact owner/repo", () => {
    expect(GitHubRepositoryResolver.resolveTarget(repos, { kind: "name", owner: "acme", name: "widgets" }).id).toBe(1);
  });
  it("resolves by id", () => {
    expect(GitHubRepositoryResolver.resolveTarget(repos, { kind: "id", id: 3 }).id).toBe(3);
  });
  it("NOT_FOUND for an inaccessible repo (no existence leak)", () => {
    expect(() => GitHubRepositoryResolver.resolveTarget(repos, { kind: "name", owner: "acme", name: "secret" })).toThrow(
      /not accessible/u,
    );
    expect(() => GitHubRepositoryResolver.resolveTarget(repos, { kind: "id", id: 999 })).toThrow(/not accessible/u);
  });
  it("REQUIRES_INPUT when a bare name is ambiguous across owners (§51)", () => {
    expect(() => GitHubRepositoryResolver.resolveTarget(repos, { kind: "bare", name: "widgets" })).toThrow(
      /Multiple accessible repositories/u,
    );
  });
  it("resolves a bare name that is unique", () => {
    expect(GitHubRepositoryResolver.resolveTarget(repos, { kind: "bare", name: "gadgets" }).id).toBe(3);
  });
});
