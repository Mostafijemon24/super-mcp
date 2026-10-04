import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { FORBIDDEN_CLOUD_TOOL_IDS } from "@super-mcp/cloud";
import { ConnectionStatus, Errors } from "@super-mcp/core";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  type Connection,
} from "@super-mcp/connections";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import { CredentialVault, EnvelopeCipher, InMemoryVaultStore } from "@super-mcp/security";
import type { AssumeRoleInput, AwsControlPlane } from "./plane.js";
import { awsProvider, AwsRoleProvider } from "./provider.js";
import { AwsService } from "./service.js";
import { AWS_PROVIDER_ID, AWS_SCOPES, scopesForServices } from "./scopes.js";
import { createAwsTools } from "./tools.js";
import type { AwsAccountContext, AwsTemporaryCredentials, Ec2Instance, S3Bucket } from "./types.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const ACCOUNT = "123456789012";
const ROLE = `arn:aws:iam::${ACCOUNT}:role/SuperMcpRead`;
const EXTERNAL = "ab".repeat(32);
const SECRET_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const SESSION = "IQoJb3JpZ2luX2VjEsessiontokenEXAM";
const ACCESS_KEY = "ASIA0123456789ABCDEF";

class FakeAws implements AwsControlPlane {
  assumeInputs: AssumeRoleInput[] = [];
  regionCalls: string[] = [];
  getStackCalls = 0;
  instances: Ec2Instance[] = [
    { instanceId: "i-abc", name: "api", state: "running", securityGroups: ["sg-1"], tags: { Name: "api" } },
    { instanceId: "i-1", name: "web-server", state: "running", securityGroups: [], tags: { Name: "web-server" } },
    { instanceId: "i-2", name: "web-server", state: "stopped", securityGroups: [], tags: { Name: "web-server" } },
  ];
  buckets: S3Bucket[] = [{ name: "widgets", creationDate: "2026-01-01T00:00:00.000Z" }];

  private temp(): AwsTemporaryCredentials {
    return {
      accessKeyId: ACCESS_KEY,
      secretAccessKey: SECRET_KEY,
      sessionToken: SESSION,
      expirationEpoch: Math.floor(Date.now() / 1000) + 3600,
    };
  }

  async assumeRole(input: AssumeRoleInput): Promise<AwsTemporaryCredentials> {
    this.assumeInputs.push(input);
    if (!input.externalId) throw new Error("probe");
    return this.temp();
  }
  async getCallerIdentity() {
    return { data: { accountId: ACCOUNT, arn: `arn:aws:sts::${ACCOUNT}:assumed-role/SuperMcpRead/s`, userId: "AROAEXAMPLE" }, requestId: "req-sts" };
  }
  async listEc2Instances() {
    return { data: this.instances, requestId: "req-ec2" };
  }
  async listEcsClusters() {
    return { data: [{ name: "web", status: "ACTIVE", runningTasksCount: 1, activeServicesCount: 1 }] };
  }
  async listEcsServices(_creds: AwsTemporaryCredentials, _region: string, cluster: string) {
    return { data: [{ cluster, service: "api", desiredCount: 2, runningCount: 2, pendingCount: 0, status: "ACTIVE", launchType: "FARGATE" }] };
  }
  async listEcrRepositories() {
    return { data: [{ repositoryName: "api", repositoryArn: `arn:aws:ecr:us-east-1:${ACCOUNT}:repository/api`, repositoryUri: "123.dkr.ecr.us-east-1.amazonaws.com/api" }] };
  }
  async listS3Buckets() {
    return { data: this.buckets };
  }
  async getS3BucketRegion(_c: AwsTemporaryCredentials, _p: string, bucket: string) {
    this.regionCalls.push(bucket);
    return { data: "us-east-1" };
  }
  async listMetrics() {
    return { data: [{ namespace: "AWS/EC2", metricName: "CPUUtilization", dimensions: [{ name: "InstanceId", value: "i-abc" }] }] };
  }
  async getMetric() {
    return { data: [{ timestamp: "2026-01-01T00:00:00.000Z", value: 1, unit: "Percent" }] };
  }
  async listHostedZones() {
    return { data: [{ id: "Z1", name: "example.com", privateZone: false, recordCount: 1 }] };
  }
  async listDnsRecords() {
    return { data: [{ name: "example.com.", type: "A", ttl: 300, values: ["192.0.2.1"] }] };
  }
  async listStacks() {
    return { data: [{ stackName: "web", status: "CREATE_COMPLETE", outputs: [] }] };
  }
  async getStack() {
    this.getStackCalls += 1;
    return { data: { stackName: "web", stackId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/web/1`, status: "CREATE_COMPLETE", outputs: [{ key: "Url" }] } };
  }
  async describeEcsService() {
    throw Errors.capabilityNotSupported("not used by read tools");
  }
  async listEcsServiceDeployments() {
    throw Errors.capabilityNotSupported("not used by read tools");
  }
  async describeTaskDefinition() {
    throw Errors.capabilityNotSupported("not used by read tools");
  }
  async describeImage() {
    throw Errors.capabilityNotSupported("not used by read tools");
  }
  async updateServiceTaskDefinition() {
    throw Errors.capabilityNotSupported("not used by read tools");
  }
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string) {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter((c) => c.status === ConnectionStatus.CONNECTED);
    const scopes = new Set<string>();
    for (const conn of conns) for (const scope of conn.scopes) scopes.add(scope);
    return { connected: conns.length > 0, scopes: [...scopes] };
  }
}

class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

function principal(org: string, role: Principal["role"] = "MANAGER"): Principal {
  return { userId: randomUUID(), organizationId: org, role };
}
function ctx(p: Principal) {
  return { principal: p, requestId: randomUUID(), executionId: randomUUID() };
}

function build() {
  const fake = new FakeAws();
  const vault = new CredentialVault(new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }), new InMemoryVaultStore());
  const store = new InMemoryConnectionStore();
  const manager = new ConnectionManager({
    connections: store,
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://x/cb",
  });
  manager.registerProvider(new AwsRoleProvider({ plane: fake }));
  const service = new AwsService({ connections: manager, plane: fake });
  const registry = new ToolRegistry();
  for (const def of createAwsTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(awsProvider);
  const auditor = new CollectingAuditor();
  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new StoreChecker(store),
    auditor,
  });
  const connect = async (org: string, scopes: readonly string[] = scopesForServices([])): Promise<Connection> => {
    const id = randomUUID();
    const credentialId = await vault.store_({
      organizationId: org,
      ref: `connection:${id}`,
      secret: JSON.stringify({
        accessToken: EXTERNAL,
        tokenType: "aws-external-id",
        expiresAt: 0,
        scopes,
        roleArn: ROLE,
        accountId: ACCOUNT,
        partition: "aws",
        allowedRegions: ["us-east-1"],
        allowedServices: ["ec2", "ecs", "ecr", "s3", "cloudwatch", "route53", "cloudformation"],
      }),
    });
    const now = new Date().toISOString();
    const account: AwsAccountContext = {
      accountId: ACCOUNT,
      displayName: "SuperMcpRead",
      roleArn: ROLE,
      partition: "aws",
      allowedRegions: ["us-east-1"],
      allowedServices: ["ec2", "ecs", "ecr", "s3", "cloudwatch", "route53", "cloudformation"],
    };
    const conn: Connection = {
      id,
      organizationId: org,
      userId: randomUUID(),
      providerId: AWS_PROVIDER_ID,
      status: ConnectionStatus.CONNECTED,
      account,
      scopes: [...scopes],
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(conn);
    return conn;
  };
  return { fake, service, executor, auditor, registry, connect };
}

describe("AWS vertical (e2e through the universal executor)", () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it("lists instances and gets one by id without returning credentials", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const listed = (await h.executor.execute("aws.ec2.instances.list", { region: "us-east-1" }, ctx(p))).output as Ec2Instance[];
    expect(listed.map((item) => item.instanceId)).toContain("i-abc");
    const got = (await h.executor.execute("aws.ec2.instance.get", { region: "us-east-1", instance: "i-abc" }, ctx(p))).output as { instanceId: string };
    expect(got.instanceId).toBe("i-abc");
    const blob = JSON.stringify(h.auditor.entries) + JSON.stringify(listed) + JSON.stringify(got);
    expect(blob).not.toContain(SECRET_KEY);
    expect(blob).not.toContain(SESSION);
    expect(blob).not.toContain(ACCESS_KEY);
    expect(blob).not.toContain(EXTERNAL);
  });

  it("requires input when an instance name is ambiguous", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(
      h.executor.execute("aws.ec2.instance.get", { region: "us-east-1", instance: "web-server" }, ctx(p)),
    ).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
  });

  it("does not assume a role or account that is not on the connection", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(
      h.service.listInstances(p, { roleArn: "arn:aws:iam::123456789012:role/Other", region: "us-east-1" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      h.executor.execute("aws.ec2.instances.list", { region: "us-east-1", accountId: "210987654321" }, ctx(p)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.fake.assumeInputs).toHaveLength(0);
  });

  it("rejects unknown and unapproved regions before STS", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(h.executor.execute("aws.ec2.instances.list", { region: "mars-1" }, ctx(p))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(h.executor.execute("aws.ec2.instances.list", { region: "eu-west-1" }, ctx(p))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.fake.assumeInputs).toHaveLength(0);
  });

  it("requires the connection scope before calling AWS", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A, [AWS_SCOPES.ACCOUNTS_READ]);
    await expect(h.executor.execute("aws.ec2.instances.list", { region: "us-east-1" }, ctx(p))).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    expect(h.fake.assumeInputs).toHaveLength(0);
  });

  it("hides connect from viewers and blocks cross-tenant connection ids", async () => {
    const authz = new AuthorizationService();
    expect(() => authz.requireAll(principal(ORG_A, "VIEWER"), ["aws.connect"])).toThrow(/lacks required permission/u);
    const p = principal(ORG_B);
    const conn = await h.connect(ORG_A);
    await h.connect(ORG_B);
    await expect(h.executor.execute("aws.accounts.list", { connectionId: conn.id }, ctx(p))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.fake.assumeInputs).toHaveLength(0);
  });

  it("requires connection selection when several exist and does not look up unknown buckets or stacks", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await h.connect(ORG_A);
    const accounts = (await h.executor.execute("aws.accounts.list", {}, ctx(p))).output as unknown[];
    expect(accounts).toHaveLength(2);
    await expect(h.executor.execute("aws.ec2.instances.list", {}, ctx(p))).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    const only = build();
    const one = principal(ORG_A);
    await only.connect(ORG_A);
    await expect(only.executor.execute("aws.s3.bucket.get", { bucket: "missing" }, ctx(one))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(only.fake.regionCalls).toHaveLength(0);
    await expect(only.executor.execute("aws.cloudformation.stack.get", { stack: "missing" }, ctx(one))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(only.fake.getStackCalls).toBe(0);
  });

  it("returns an observed health summary and no generic cloud tools", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const health = (await h.executor.execute("aws.health.summary", {}, ctx(p))).output as { consistency: string; sources: { source: string }[] };
    expect(health.consistency).toBe("OBSERVED");
    expect(health.sources.map((source) => source.source)).toContain("ec2.DescribeInstances");
    const ids = h.registry.list().map((tool) => tool.id);
    for (const forbidden of FORBIDDEN_CLOUD_TOOL_IDS) expect(ids).not.toContain(forbidden);
    expect(ids).toContain("aws.cloudwatch.metric.get");
  });
});
