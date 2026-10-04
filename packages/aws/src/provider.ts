import { AppError, ConnectionStatus, Errors } from "@super-mcp/core";
import type {
  AuthorizationRedirect,
  BuildAuthorizationInput,
  ConnectionAccount,
  ConnectionProvider,
  ExchangeCodeInput,
  HealthResult,
  TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import { externalIdFromCodeChallenge, externalIdFromVerifier, parseConnectCode, parseRoleArn } from "./identity.js";
import type { AwsControlPlane } from "./plane.js";
import { AWS_PROVIDER_ID, scopesForServices } from "./scopes.js";
import type { AwsAccountContext, AwsStoredToken } from "./types.js";

export const awsProvider: ProviderDefinition = {
  id: AWS_PROVIDER_ID,
  name: "AWS",
  version: "1.0.0",
  category: "CLOUD",
  capabilities: [
    "aws.accounts.read",
    "aws.ec2.read",
    "aws.ecs.read",
    "aws.ecr.read",
    "aws.s3.read",
    "aws.cloudwatch.read",
    "aws.route53.read",
    "aws.cloudformation.read",
    "aws.health.read",
  ],
  requiredCredentials: ["aws-sts-assume-role"],
  documentation: "docs/AWS.md",
};

export interface AwsRoleProviderDeps {
  readonly plane: AwsControlPlane;
}

/**
 * Cross-account IAM role connection.
 *
 * Super MCP's platform principal calls STS AssumeRole on a customer role.
 * The external ID is generated here (from the server-side PKCE verifier) and
 * must be required by the role trust policy. Customer access keys are not
 * accepted. The vault stores the external ID plus the approved role ARN —
 * never temporary credentials.
 */
export class AwsRoleProvider implements ConnectionProvider {
  readonly id = AWS_PROVIDER_ID;
  readonly displayName = "AWS";
  readonly defaultScopes = scopesForServices([]);

  constructor(private readonly deps: AwsRoleProviderDeps) {}

  buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const externalId = externalIdFromCodeChallenge(input.codeChallenge);
    const url = new URL("https://console.aws.amazon.com/iam/home");
    url.searchParams.set("state", input.state);
    url.searchParams.set("external_id", externalId);
    url.hash = "/roles";
    return { authorizationUrl: url.toString(), state: input.state };
  }

  async exchangeCode(input: ExchangeCodeInput): Promise<AwsStoredToken> {
    const payload = parseConnectCode(input.code);
    const role = parseRoleArn(payload.roleArn);
    const externalId = externalIdFromVerifier(input.codeVerifier);
    await this.assertTrustRequiresExternalId(role.arn);
    const creds = await this.deps.plane.assumeRole({
      roleArn: role.arn,
      externalId,
      sessionName: "super-mcp-connect",
      durationSeconds: 900,
    });
    const identity = await this.deps.plane.getCallerIdentity(creds, role.partition);
    if (identity.data.accountId !== role.accountId) {
      throw Errors.validation("Assumed role account does not match the role ARN");
    }
    return {
      accessToken: externalId,
      tokenType: "aws-external-id",
      expiresAt: 0,
      scopes: scopesForServices(payload.services),
      roleArn: role.arn,
      accountId: role.accountId,
      partition: role.partition,
      allowedRegions: payload.regions,
      allowedServices: payload.services,
    };
  }

  async refresh(tokenSet: TokenSet): Promise<TokenSet> {
    return tokenSet;
  }

  async revoke(_tokenSet: TokenSet): Promise<void> {
    // Local disconnect drops the vault record. Deleting the customer IAM role
    // is an AWS-side action and is intentionally not performed here.
  }

  async discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount> {
    const stored = tokenSet as AwsStoredToken;
    const role = parseRoleArn(stored.roleArn);
    const account: AwsAccountContext = {
      accountId: stored.accountId,
      displayName: role.roleName,
      roleArn: stored.roleArn,
      partition: stored.partition,
      allowedRegions: stored.allowedRegions ?? [],
      allowedServices: stored.allowedServices ?? [],
    };
    return account;
  }

  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    const stored = tokenSet as AwsStoredToken;
    const creds = await this.deps.plane.assumeRole({
      roleArn: stored.roleArn,
      externalId: stored.accessToken,
      sessionName: "super-mcp-health",
      durationSeconds: 900,
    });
    const identity = await this.deps.plane.getCallerIdentity(creds, stored.partition);
    if (identity.data.accountId !== stored.accountId) {
      throw Errors.forbidden("Caller identity does not match the connected AWS account");
    }
    return {
      status: ConnectionStatus.CONNECTED,
      checkedAt: new Date().toISOString(),
      detail: identity.data.accountId,
    };
  }

  private async assertTrustRequiresExternalId(roleArn: string): Promise<void> {
    try {
      await this.deps.plane.assumeRole({
        roleArn,
        sessionName: "super-mcp-probe",
        durationSeconds: 900,
      });
      throw Errors.validation(
        "Refusing to store a role whose trust policy does not require the Super MCP external ID",
      );
    } catch (error) {
      if (error instanceof AppError && (error.code === "SCOPE_REQUIRED" || error.code === "FORBIDDEN")) return;
      throw error;
    }
  }
}
