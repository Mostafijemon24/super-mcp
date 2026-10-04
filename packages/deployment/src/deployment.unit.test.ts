import { describe, expect, it } from "vitest";
import { requireImmutableImage } from "./image.js";
import { assertChecksAcceptable } from "./checks.js";
import { assertTransition } from "./state.js";
import { judgeRollout } from "./rollout.js";
import { decideHealth, judgeRecovery, selectRollbackCandidate } from "./health.js";
import type { DeploymentRecord } from "./types.js";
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

  it("keeps rollback states instead of collapsing them to failed", () => {
    const target = "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2";
    const base = service();
    expect(decideHealth({
      service: { ...base, serviceDeployments: [{ status: "ROLLBACK_IN_PROGRESS" }] },
      expectedTaskDefinitionArn: target,
      expectedImageDigest: DIGEST,
      liveImageDigest: DIGEST,
      previous: "FAILED",
    }).health).toBe("RECOVERING");
    expect(decideHealth({
      service: { ...base, serviceDeployments: [{ status: "ROLLBACK_FAILED" }] },
      expectedTaskDefinitionArn: target,
      expectedImageDigest: DIGEST,
      previous: "RECOVERING",
    }).health).toBe("FAILED");
    expect(decideHealth({
      service: base,
      expectedTaskDefinitionArn: target,
      expectedImageDigest: DIGEST,
      liveImageDigest: DIGEST,
      previous: "UNKNOWN",
    }).evidence.taskDefinitionMatched).toBe(true);
    expect(judgeRecovery({ ...base, serviceDeployments: [{ status: "ROLLBACK_SUCCESSFUL" }] }, target, true)).toBe("ROLLED_BACK");
    expect(judgeRecovery(service({ runningCount: 0 }), target, true)).toBe("RECOVERY_FAILED");
  });

  it("selects the latest verified-good deployment for the same service", () => {
    const binding = {
      id: "binding",
      organizationId: "org",
      ecsServiceArn: "svc",
      awsAccountId: "123456789012",
      awsRegion: "us-east-1",
    } as const;
    const row = (id: string, when: string, status: DeploymentRecord["status"] = "DEPLOYED"): DeploymentRecord => ({
      id,
      organizationId: "org",
      bindingId: "binding",
      actorId: "user",
      status,
      operation: "DEPLOY",
      provenance: "SUPER_MCP",
      environment: "production",
      commitSha: "a".repeat(40),
      currentTaskDefinition: "old",
      targetTaskDefinition: id,
      targetImageDigest: DIGEST,
      awsAccountId: binding.awsAccountId,
      awsRegion: binding.awsRegion,
      ecsClusterArn: "cluster",
      ecsServiceArn: "svc",
      idempotencyKey: id,
      healthStatus: "HEALTHY",
      verifiedGoodAt: when,
      createdAt: when,
    });
    const chosen = selectRollbackCandidate(
      [row("a", "2026-01-01T00:00:00.000Z"), row("b", "2026-02-01T00:00:00.000Z"), row("c", "2026-03-01T00:00:00.000Z", "VERIFICATION_FAILED")],
      binding as unknown as Parameters<typeof selectRollbackCandidate>[1],
      "failed",
    );
    expect(chosen?.id).toBe("b");
  });

  it("rejects a second rollback after recovery failed", () => {
    expect(() => assertTransition("ROLLBACK_FAILED", "ROLLED_BACK")).toThrow(/cannot move/u);
    expect(() => assertTransition("RECOVERY_FAILED", "ROLLED_BACK")).toThrow(/cannot move/u);
    expect(() => assertTransition("VERIFICATION_FAILED", "DEPLOYED")).toThrow(/cannot move/u);
  });

  it("keeps the ECS mutation to the task definition", () => {
    expect(Object.keys(ecsTaskDefinitionUpdateInput({ cluster: "c", service: "s", taskDefinition: "td" })).sort()).toEqual([
      "cluster",
      "service",
      "taskDefinition",
    ]);
  });
});
