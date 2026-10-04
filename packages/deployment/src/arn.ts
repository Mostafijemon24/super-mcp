import { Errors } from "@super-mcp/core";

const ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):([a-z0-9-]+):([a-z0-9-]*):(\d{12}):(.+)$/u;

export interface ParsedArn {
  readonly partition: string;
  readonly service: string;
  readonly region: string;
  readonly accountId: string;
  readonly resource: string;
}

export function parseAwsArn(arn: string): ParsedArn {
  const match = ARN_RE.exec(arn);
  if (!match?.[1] || !match[2] || match[3] === undefined || !match[4] || !match[5]) {
    throw Errors.validation("Invalid AWS ARN");
  }
  return {
    partition: match[1],
    service: match[2],
    region: match[3],
    accountId: match[4],
    resource: match[5],
  };
}

export function assertArnScope(
  arn: string,
  expected: { partition: string; service: string; region: string; accountId: string },
): ParsedArn {
  const parsed = parseAwsArn(arn);
  if (
    parsed.partition !== expected.partition ||
    parsed.service !== expected.service ||
    parsed.region !== expected.region ||
    parsed.accountId !== expected.accountId
  ) {
    throw Errors.notFound("AWS resource is outside the deployment binding");
  }
  return parsed;
}

export function taskDefinitionIdentity(
  arn: string,
  expected: { partition: string; region: string; accountId: string },
): { family: string; revision: number } {
  const parsed = assertArnScope(arn, { ...expected, service: "ecs" });
  const match = /^task-definition\/([A-Za-z0-9_-]+):(\d+)$/u.exec(parsed.resource);
  if (!match?.[1] || !match[2]) throw Errors.validation("Task definition must be an exact family:revision ARN");
  return { family: match[1], revision: Number(match[2]) };
}

export function ecrRepositoryName(
  arn: string,
  expected: { partition: string; region: string; accountId: string },
): string {
  const parsed = assertArnScope(arn, { ...expected, service: "ecr" });
  const match = /^repository\/([A-Za-z0-9_./-]+)$/u.exec(parsed.resource);
  if (!match?.[1] || match[1].includes("..")) throw Errors.validation("Invalid ECR repository ARN");
  return match[1];
}
