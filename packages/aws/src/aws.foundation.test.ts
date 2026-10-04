import { describe, expect, it } from "vitest";
import { Errors } from "@super-mcp/core";
import { validateMetricQuery } from "./cloudwatch.js";
import { mapAwsSdkError } from "./errors.js";
import { externalIdFromVerifier, parseConnectCode, parseRoleArn } from "./identity.js";
import type { AwsControlPlane } from "./plane.js";
import { AwsRoleProvider } from "./provider.js";
import { resolveRegion, resolveUnique } from "./resolvers.js";
import { AwsSessionBroker } from "./session.js";
import type { AwsAccountContext, AwsTemporaryCredentials } from "./types.js";
import { ecsTaskDefinitionUpdateInput } from "./ecs-deploy.js";
import { createSdkAwsControlPlane } from "./sdk-plane.js";

const ROLE = "arn:aws:iam::123456789012:role/SuperMcpRead";

function account(): AwsAccountContext {
  return {
    accountId: "123456789012",
    roleArn: ROLE,
    partition: "aws",
    allowedRegions: ["us-east-1"],
    allowedServices: ["ec2"],
  };
}

function creds(expirationEpoch: number): AwsTemporaryCredentials {
  return {
    accessKeyId: "ASIA0123456789ABCDEF",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    sessionToken: "IQoJb3JpZ2luX2VjEsession",
    expirationEpoch,
  };
}

function plane(opts: { trustsWithoutExternalId?: boolean; expiration?: () => number } = {}): AwsControlPlane & { assumeInputs: { externalId?: string; roleArn: string }[] } {
  const assumeInputs: { externalId?: string; roleArn: string }[] = [];
  const fake = {
    assumeInputs,
    async assumeRole(input: { roleArn: string; externalId?: string; sessionName: string; durationSeconds: number }) {
      assumeInputs.push({ roleArn: input.roleArn, ...(input.externalId ? { externalId: input.externalId } : {}) });
      if (!input.externalId && !opts.trustsWithoutExternalId) throw Errors.scopeRequired(["sts:AssumeRole"]);
      return creds(opts.expiration ? opts.expiration() : Math.floor(Date.now() / 1000) + 3600);
    },
    async getCallerIdentity() {
      return { data: { accountId: "123456789012", arn: "arn:aws:sts::123456789012:assumed-role/SuperMcpRead/s", userId: "AROAEXAMPLE" } };
    },
  };
  return fake as unknown as AwsControlPlane & { assumeInputs: { externalId?: string; roleArn: string }[] };
}

describe("AWS identity and session", () => {
  it("derives an AWS-safe external id and parses only IAM role ARNs", () => {
    const externalId = externalIdFromVerifier("verifier-value-with-enough-entropy");
    expect(externalId).toMatch(/^[0-9a-f]{64}$/u);
    expect(externalId.includes("_")).toBe(false);
    expect(parseRoleArn(ROLE).accountId).toBe("123456789012");
    expect(() => parseRoleArn("arn:aws:iam::123456789012:user/not-a-role")).toThrow(/role ARN/u);
    expect(parseConnectCode(JSON.stringify({ roleArn: ROLE, regions: ["us-east-1"], services: ["ec2"] })).services).toEqual(["ec2"]);
  });

  it("refuses a role that can be assumed without the external id", async () => {
    const fake = plane({ trustsWithoutExternalId: true });
    const provider = new AwsRoleProvider({ plane: fake });
    await expect(
      provider.exchangeCode({ code: ROLE, redirectUri: "https://x/cb", codeVerifier: "verifier-value" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.assumeInputs).toHaveLength(1);
    expect(fake.assumeInputs[0]?.externalId).toBeUndefined();
  });

  it("stores the external id, not temporary credentials", async () => {
    const fake = plane();
    const provider = new AwsRoleProvider({ plane: fake });
    const token = await provider.exchangeCode({
      code: JSON.stringify({ roleArn: ROLE, regions: ["us-east-1"] }),
      redirectUri: "https://x/cb",
      codeVerifier: "verifier-value",
    });
    expect(token.tokenType).toBe("aws-external-id");
    expect(JSON.stringify(token)).not.toContain("wJalrXUtnFEMI");
    expect(JSON.stringify(token)).not.toContain("ASIA0123456789ABCDEF");
    const discovered = await provider.discoverAccount(token);
    expect(JSON.stringify(discovered)).not.toContain(token.accessToken);
  });

  it("does not call STS for an unapproved role and refreshes expired credentials", async () => {
    let now = 1_000_000_000_000;
    const fake = plane({ expirationEpoch: Math.floor(now / 1000) + 30 });
    const broker = new AwsSessionBroker(fake, () => now);
    await expect(
      broker.get({
        connectionId: "conn",
        account: account(),
        externalId: "a".repeat(32),
        requestedRoleArn: "arn:aws:iam::123456789012:role/Other",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.assumeInputs).toHaveLength(0);

    const fresh = plane({ expiration: () => Math.floor(now / 1000) + 3600 });
    const live = new AwsSessionBroker(fresh, () => now);
    await live.get({ connectionId: "conn", account: account(), externalId: "b".repeat(32) });
    await live.get({ connectionId: "conn", account: account(), externalId: "b".repeat(32) });
    expect(fresh.assumeInputs).toHaveLength(1);
    now += 3700 * 1000;
    await live.get({ connectionId: "conn", account: account(), externalId: "b".repeat(32) });
    expect(fresh.assumeInputs).toHaveLength(2);
  });

  it("fails closed on region and metric bounds", () => {
    expect(resolveRegion(["us-east-1"])).toBe("us-east-1");
    expect(() => resolveRegion(["us-east-1", "eu-west-1"])).toThrow(/REQUIRES_INPUT|Region is required/u);
    expect(() => resolveRegion(["us-east-1"], "eu-west-1")).toThrow(/not approved/u);
    expect(() => resolveRegion(["us-east-1"], "not-a-region")).toThrow(/Unknown AWS region/u);
    expect(() =>
      validateMetricQuery({
        namespace: "AWS/EC2",
        metricName: "SEARCH(CPU)",
        statistic: "Average",
        periodSeconds: 60,
        startTime: "2026-01-01T00:00:00Z",
        endTime: "2026-01-01T01:00:00Z",
      }),
    ).toThrow(/metric name/u);
    expect(() =>
      validateMetricQuery({
        namespace: "AWS/EC2",
        metricName: "CPUUtilization",
        statistic: "Average",
        periodSeconds: 60,
        startTime: "2010-01-01T00:00:00Z",
        endTime: "2026-01-01T00:00:00Z",
      }),
    ).toThrow(/7 day/u);
    expect(() => resolveUnique([{ id: "i-1", name: "web" }, { id: "i-2", name: "web" }], "web", "instance")).toThrow(/REQUIRES_INPUT|Multiple/u);
  });

  it("maps throttling to RATE_LIMITED and rejects endpoint overrides", () => {
    expect(mapAwsSdkError({ name: "ThrottlingException", $metadata: { httpStatusCode: 429 } }).code).toBe("RATE_LIMITED");
    expect(() =>
      createSdkAwsControlPlane({
        platformAccessKeyId: "AKIAIOSFODNN7EXAMPLE",
        platformSecretAccessKey: "secret",
        endpoint: "https://evil.example",
      }),
    ).toThrow(/endpoint cannot be overridden/u);
  });

  it("builds an ECS update with only the task definition", () => {
    const input = ecsTaskDefinitionUpdateInput({
      cluster: "web",
      service: "api",
      taskDefinition: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2",
    });
    expect(Object.keys(input).sort()).toEqual(["cluster", "service", "taskDefinition"]);
  });
});
