import { describe, expect, it } from "vitest";
import { requireImmutableImage } from "./image.js";
import { assertChecksAcceptable } from "./checks.js";
import { assertTransition } from "./state.js";
import { judgeRollout } from "./rollout.js";
import { ecsTaskDefinitionUpdateInput } from "@super-mcp/aws";
import type { EcsServiceSnapshot } from "./types.js";

const ACCOUNT = "123456789012";
const REGION = "us-east-1";
const DIGEST = `sha256:${"ab".repeat(32)}`;

function service(over: Partial<EcsServiceSnapshot> = {}): EcsServiceSnapshot {
  return {
    name: "api",
    arn: "arn:aws:ecs:us-east-1:123456789012:service/web/api",
    taskDefinitionArn: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2",
    desiredCount: 2,
    runningCount: 2,
    pendingCount: 0,
    deployments: [{ taskDefinition: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2", rolloutState: "COMPLETED" }],
    ...over,
  };
}

describe("deployment rules", () => {
  it("accepts only an immutable image in the bound repository", () => {
    const image = `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api@${DIGEST}`;
    expect(requireImmutableImage(image, { accountId: ACCOUNT, region: REGION, repositoryName: "api", partition: "aws" }).digest).toBe(DIGEST);
    expect(() => requireImmutableImage(`${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api:latest`, { accountId: ACCOUNT, region: REGION, repositoryName: "api", partition: "aws" })).toThrow(/digest/u);
    expect(() => requireImmutableImage(`${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/other@${DIGEST}`, { accountId: ACCOUNT, region: REGION, repositoryName: "api", partition: "aws" })).toThrow(/digest/u);
  });

  it("blocks failed, pending, and missing checks without naming a required check", () => {
    expect(() => assertChecksAcceptable([])).toThrow(/No GitHub checks/u);
    expect(() => assertChecksAcceptable([{ name: "ci", status: "completed", conclusion: "failure" }])).toThrow(/not successful/u);
    expect(() => assertChecksAcceptable([{ name: "ci", status: "in_progress" }])).toThrow(/not successful/u);
    expect(() => assertChecksAcceptable([{ name: "ci", status: "completed", conclusion: "success" }, { name: "lint", status: "completed", conclusion: "skipped" }])).not.toThrow();
  });

  it("rejects promoting a failed deployment to deployed", () => {
    expect(() => assertTransition("VERIFICATION_FAILED", "DEPLOYED")).toThrow(/cannot move/u);
    expect(() => assertTransition("EXECUTING", "DEPLOYED")).not.toThrow();
  });

  it("does not treat a completed rollout on the wrong revision as deployed", () => {
    const target = "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2";
    expect(judgeRollout(service(), target)).toBe("DEPLOYED");
    expect(judgeRollout(service({
      taskDefinitionArn: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:1",
      deployments: [{ taskDefinition: target, rolloutState: "COMPLETED" }],
    }), target)).toBe("VERIFICATION_FAILED");
    expect(judgeRollout(service({
      taskDefinitionArn: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:1",
      deployments: [{ taskDefinition: target, rolloutState: "IN_PROGRESS" }],
    }), target)).toBe("PENDING_VERIFICATION");
    expect(judgeRollout(service({
      deployments: [{ taskDefinition: target, rolloutState: "FAILED" }],
    }), target)).toBe("VERIFICATION_FAILED");
  });

  it("keeps the ECS mutation to the task definition", () => {
    expect(Object.keys(ecsTaskDefinitionUpdateInput({ cluster: "c", service: "s", taskDefinition: "td" })).sort()).toEqual([
      "cluster",
      "service",
      "taskDefinition",
    ]);
  });
});
