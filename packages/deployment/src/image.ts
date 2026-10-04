import { Errors } from "@super-mcp/core";

/**
 * Staging and production both require `repository@sha256:<digest>`.
 * Tags, including `latest`, are rejected. A tag is not rewritten into a digest.
 */
export function requireImmutableImage(
  image: string,
  expected: { accountId: string; region: string; repositoryName: string; partition: string },
): { digest: string } {
  const suffix = expected.partition === "aws-cn" ? "amazonaws.com.cn" : "amazonaws.com";
  const host = `${expected.accountId}.dkr.ecr.${expected.region}.${suffix}`;
  const escapedHost = host.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const escapedRepo = expected.repositoryName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`^${escapedHost}/${escapedRepo}@sha256:([a-f0-9]{64})$`, "u").exec(image);
  if (!match?.[1]) {
    throw Errors.blocked(
      "Deployment requires an immutable ECR image digest in the bound repository. Tags are not accepted.",
    );
  }
  return { digest: `sha256:${match[1]}` };
}
