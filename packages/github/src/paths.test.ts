import { describe, expect, it } from "vitest";
import { isSensitivePath, normalizeRepoPath } from "./paths.js";

describe("normalizeRepoPath", () => {
  it("normalizes a relative path", () => {
    expect(normalizeRepoPath("src/./app.ts")).toBe("src/app.ts");
    expect(normalizeRepoPath("README.md")).toBe("README.md");
  });

  it("rejects traversal", () => {
    expect(() => normalizeRepoPath("../../etc/passwd")).toThrow(/traversal/u);
    expect(() => normalizeRepoPath("src/../../secret")).toThrow(/traversal/u);
  });

  it("rejects absolute / drive / NUL paths", () => {
    expect(() => normalizeRepoPath("/etc/passwd")).toThrow(/Unsafe/u);
    expect(() => normalizeRepoPath("C:/win")).toThrow(/Unsafe/u);
    expect(() => normalizeRepoPath("a\0b")).toThrow(/Unsafe/u);
  });

  it("rejects empty paths", () => {
    expect(() => normalizeRepoPath("   ")).toThrow();
    expect(() => normalizeRepoPath("/")).toThrow();
  });
});

describe("isSensitivePath", () => {
  it("flags CI/CD + infra + lockfiles + secrets", () => {
    expect(isSensitivePath(".github/workflows/deploy.yml")).toBe(true);
    expect(isSensitivePath("Dockerfile")).toBe(true);
    expect(isSensitivePath("docker-compose.yml")).toBe(true);
    expect(isSensitivePath("terraform/main.tf")).toBe(true);
    expect(isSensitivePath("infra/eks.tf")).toBe(true);
    expect(isSensitivePath("k8s/deployment.yaml")).toBe(true);
    expect(isSensitivePath("package.json")).toBe(true);
    expect(isSensitivePath("pnpm-lock.yaml")).toBe(true);
    expect(isSensitivePath(".env.production")).toBe(true);
  });

  it("does not flag ordinary source files", () => {
    expect(isSensitivePath("src/app.ts")).toBe(false);
    expect(isSensitivePath("docs/README.md")).toBe(false);
  });
});
