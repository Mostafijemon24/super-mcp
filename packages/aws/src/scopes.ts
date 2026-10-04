export const AWS_PROVIDER_ID = "aws";

export const AWS_SCOPES = {
  CONNECTION_READ: "aws.connection.read",
  ACCOUNTS_READ: "aws.accounts.read",
  EC2_READ: "aws.ec2.read",
  ECS_READ: "aws.ecs.read",
  ECR_READ: "aws.ecr.read",
  S3_READ: "aws.s3.read",
  CLOUDWATCH_READ: "aws.cloudwatch.read",
  ROUTE53_READ: "aws.route53.read",
  CLOUDFORMATION_READ: "aws.cloudformation.read",
  HEALTH_READ: "aws.health.read",
} as const;

export type AwsScope = (typeof AWS_SCOPES)[keyof typeof AWS_SCOPES];

export const AWS_SERVICE_NAMES = ["ec2", "ecs", "ecr", "s3", "cloudwatch", "route53", "cloudformation"] as const;
export type AwsServiceName = (typeof AWS_SERVICE_NAMES)[number];

const SERVICE_SCOPE: Record<AwsServiceName, AwsScope> = {
  ec2: AWS_SCOPES.EC2_READ,
  ecs: AWS_SCOPES.ECS_READ,
  ecr: AWS_SCOPES.ECR_READ,
  s3: AWS_SCOPES.S3_READ,
  cloudwatch: AWS_SCOPES.CLOUDWATCH_READ,
  route53: AWS_SCOPES.ROUTE53_READ,
  cloudformation: AWS_SCOPES.CLOUDFORMATION_READ,
};

export function scopesForServices(services: readonly AwsServiceName[]): AwsScope[] {
  const selected = services.length === 0 ? AWS_SERVICE_NAMES : services;
  const scopes = new Set<AwsScope>([
    AWS_SCOPES.CONNECTION_READ,
    AWS_SCOPES.ACCOUNTS_READ,
    AWS_SCOPES.HEALTH_READ,
  ]);
  for (const service of selected) scopes.add(SERVICE_SCOPE[service]);
  return [...scopes];
}

export function parseServiceList(values: readonly string[] | undefined): AwsServiceName[] {
  if (!values || values.length === 0) return [...AWS_SERVICE_NAMES];
  const out: AwsServiceName[] = [];
  for (const value of values) {
    if (!(AWS_SERVICE_NAMES as readonly string[]).includes(value)) {
      throw new Error(`UNKNOWN_SERVICE:${value}`);
    }
    out.push(value as AwsServiceName);
  }
  return out;
}
