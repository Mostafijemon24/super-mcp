import { Errors } from "@super-mcp/core";

/**
 * Normalized identity for a cloud resource (Phase 13).
 *
 * Providers do not share one API, but every resource operation resolves to this
 * shape before it is returned. Identity is explicit — names that merely look
 * alike are not a relationship.
 */
export interface CloudResourceReference {
  readonly provider: string;
  readonly accountId: string;
  readonly region?: string;
  readonly service: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceArn?: string;
}

const REQUIRED = ["provider", "accountId", "service", "resourceType", "resourceId"] as const;

export function cloudResource(ref: CloudResourceReference): CloudResourceReference {
  for (const key of REQUIRED) {
    const value = ref[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw Errors.validation(`Cloud resource reference missing ${key}`);
    }
  }
  return {
    provider: ref.provider,
    accountId: ref.accountId,
    service: ref.service,
    resourceType: ref.resourceType,
    resourceId: ref.resourceId,
    ...(ref.region ? { region: ref.region } : {}),
    ...(ref.resourceArn ? { resourceArn: ref.resourceArn } : {}),
  };
}

/** Reject AI-supplied provider destinations. The provider chooses the endpoint. */
export function rejectProviderUrl(value: string, label: string): void {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)) {
    throw Errors.validation(`${label} cannot be a URL`);
  }
}
