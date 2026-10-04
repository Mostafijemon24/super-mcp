import { describe, expect, it } from "vitest";
import { approvalTargetsMatch, buildCloudApprovalTarget } from "./approval.js";
import { collectPages } from "./limits.js";
import { CLOUD_MUTATION_CATEGORIES, futureMutationPolicy } from "./policy.js";
import { FORBIDDEN_CLOUD_TOOL_IDS, namesImplyDeploymentRelationship } from "./relationship.js";
import { cloudResource, rejectProviderUrl } from "./resource.js";
import * as cloud from "./index.js";

describe("cloud foundation", () => {
  it("does not treat similar names as a deployment relationship", () => {
    expect(namesImplyDeploymentRelationship("avonix-web", "avonix-web")).toBe(false);
  });

  it("binds approval identity and rejects a different resource ARN", () => {
    const a = buildCloudApprovalTarget({
      provider: "aws",
      connectionId: "conn_1",
      accountId: "123456789012",
      region: "us-east-1",
      service: "ec2",
      resourceId: "i-abc",
      resourceArn: "arn:aws:ec2:us-east-1:123456789012:instance/i-abc",
      operation: "future.mutate",
      requestedState: "stopped",
      risk: "HIGH",
    });
    const b = { ...a, resourceArn: "arn:aws:ec2:us-east-1:123456789012:instance/i-def" };
    expect(approvalTargetsMatch(a, a)).toBe(true);
    expect(approvalTargetsMatch(a, b)).toBe(false);
    expect(() => buildCloudApprovalTarget({ ...a, resourceId: "" })).toThrow(/resourceId/u);
  });

  it("classifies every future mutation category as approval-gated", () => {
    for (const category of CLOUD_MUTATION_CATEGORIES) {
      expect(futureMutationPolicy(category)).toEqual({ riskLevel: "HIGH", requiresApproval: true });
    }
    expect(() => futureMutationPolicy("terraform-apply")).toThrow(/Unknown/u);
  });

  it("stops pagination at the item cap without requesting further pages", async () => {
    let calls = 0;
    const items = await collectPages({
      maxPages: 10,
      maxItems: 3,
      load: async (cursor?: string) => {
        calls += 1;
        const start = cursor ? Number(cursor) : 0;
        return { items: [start, start + 1], nextCursor: String(start + 2) };
      },
    });
    expect(items).toEqual([0, 1, 2]);
    expect(calls).toBe(2);
  });

  it("rejects URL destinations and incomplete resource references", () => {
    expect(() => rejectProviderUrl("https://evil.example/sts", "endpoint")).toThrow(/URL/u);
    expect(() => cloudResource({
      provider: "aws",
      accountId: "",
      service: "ec2",
      resourceType: "instance",
      resourceId: "i-1",
    })).toThrow(/accountId/u);
  });

  it("exports no generic request surface", () => {
    const names = Object.keys(cloud);
    expect(names.some((name) => /^(request|fetch|execute|proxy|shell)$/iu.test(name))).toBe(false);
    expect(FORBIDDEN_CLOUD_TOOL_IDS).toContain("aws.sts.assume-any-role");
  });
});
