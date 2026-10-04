import { Errors } from "@super-mcp/core";
import { assertExternalId, sessionName } from "./identity.js";
import type { AwsControlPlane } from "./plane.js";
import { resolveApprovedAccount, resolveApprovedRole } from "./resolvers.js";
import type { AwsAccountContext, AwsTemporaryCredentials } from "./types.js";

const ASSUME_SECONDS = 3600;
const SKEW_SECONDS = 60;

/**
 * In-memory cache of STS temporary credentials. Expired sessions are dropped
 * and re-assumed. Credentials are never written to the vault or connection JSON.
 */
export class TemporaryCredentialCache {
  private readonly entries = new Map<string, AwsTemporaryCredentials>();

  constructor(
    private readonly now: () => number,
    private readonly skewSeconds = SKEW_SECONDS,
  ) {}

  get(key: string): AwsTemporaryCredentials | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    const nowSec = Math.floor(this.now() / 1000);
    if (hit.expirationEpoch - this.skewSeconds <= nowSec) {
      this.entries.delete(key);
      return undefined;
    }
    return hit;
  }

  set(key: string, creds: AwsTemporaryCredentials): void {
    this.entries.set(key, creds);
  }
}

export class AwsSessionBroker {
  private readonly cache: TemporaryCredentialCache;

  constructor(
    private readonly plane: AwsControlPlane,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.cache = new TemporaryCredentialCache(now);
  }

  /**
   * Assume only the role stored on the connection. An unapproved role ARN or
   * account id fails before STS is called.
   */
  async get(input: {
    readonly connectionId: string;
    readonly account: AwsAccountContext;
    readonly externalId: string;
    readonly requestedRoleArn?: string;
    readonly requestedAccountId?: string;
  }): Promise<AwsTemporaryCredentials> {
    const roleArn = resolveApprovedRole(input.account, input.requestedRoleArn);
    resolveApprovedAccount(input.account, input.requestedAccountId);
    const externalId = assertExternalId(input.externalId);
    const key = `${input.connectionId}:${roleArn}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const fresh = await this.plane.assumeRole({
      roleArn,
      externalId,
      sessionName: sessionName(input.connectionId),
      durationSeconds: ASSUME_SECONDS,
    });
    const nowSec = Math.floor(this.now() / 1000);
    if (fresh.expirationEpoch - SKEW_SECONDS <= nowSec) {
      throw Errors.providerUnavailable("AWS returned expired temporary credentials");
    }
    this.cache.set(key, fresh);
    return fresh;
  }
}
