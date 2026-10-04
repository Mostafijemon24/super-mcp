import { Errors } from "@super-mcp/core";

/**
 * Explicit region allowlist. A region string is never turned into an endpoint
 * unless it is in this set. Unknown regions fail closed — we do not guess, and
 * we never substitute us-east-1 when a regional resource is missing.
 *
 * `globalSigningRegion` is only the SigV4 region for global control planes
 * (STS, S3 ListBuckets, Route 53). It is not a resource-region fallback.
 */
export const AWS_REGIONS = [
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
  "af-south-1",
  "ap-east-1",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ap-southeast-4",
  "ap-southeast-5",
  "ap-southeast-7",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "ca-central-1",
  "ca-west-1",
  "eu-central-1",
  "eu-central-2",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "il-central-1",
  "me-south-1",
  "me-central-1",
  "mx-central-1",
  "sa-east-1",
  "us-gov-east-1",
  "us-gov-west-1",
  "cn-north-1",
  "cn-northwest-1",
] as const;

const REGION_SET = new Set<string>(AWS_REGIONS);

export function isKnownRegion(region: string): boolean {
  return REGION_SET.has(region);
}

export function assertKnownRegion(region: string): string {
  if (!isKnownRegion(region)) {
    throw Errors.validation(`Unknown AWS region: ${region}`);
  }
  return region;
}

/** Signing region for global AWS endpoints. Not a substitute for a missing resource region. */
export function globalSigningRegion(partition: string): string {
  if (partition === "aws-cn") return "cn-north-1";
  if (partition === "aws-us-gov") return "us-gov-west-1";
  return "us-east-1";
}
