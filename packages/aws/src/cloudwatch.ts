import { Errors } from "@super-mcp/core";
import { CLOUD_METRIC_LIMITS } from "@super-mcp/cloud";
import type { MetricQuery } from "./types.js";

/** Allowlisted namespaces. Metric math and search expressions are rejected. */
export const CLOUDWATCH_NAMESPACES = [
  "AWS/EC2",
  "AWS/ECS",
  "AWS/ECR",
  "AWS/S3",
  "AWS/ELB",
  "AWS/ApplicationELB",
  "AWS/NetworkELB",
  "AWS/Route53",
] as const;

const NAMESPACE_SET = new Set<string>(CLOUDWATCH_NAMESPACES);
const METRIC_RE = /^[A-Za-z0-9./_:-]{1,255}$/u;
const DIM_RE = /^[A-Za-z0-9._:/#-]{1,255}$/u;

export function assertMetricNamespace(namespace: string): string {
  if (!NAMESPACE_SET.has(namespace)) {
    throw Errors.validation(`CloudWatch namespace is not allowlisted: ${namespace}`);
  }
  return namespace;
}

export function validateMetricQuery(input: MetricQuery): MetricQuery {
  assertMetricNamespace(input.namespace);
  if (!METRIC_RE.test(input.metricName) || /[()\s]|SEARCH|METRICS|SELECT/iu.test(input.metricName)) {
    throw Errors.validation("CloudWatch metric name is not allowlisted syntax");
  }
  if (input.periodSeconds % 60 !== 0 || input.periodSeconds < CLOUD_METRIC_LIMITS.minPeriodSeconds || input.periodSeconds > CLOUD_METRIC_LIMITS.maxPeriodSeconds) {
    throw Errors.validation("CloudWatch period must be a multiple of 60 seconds within the allowed range");
  }
  const dimensions = input.dimensions ?? [];
  if (dimensions.length > 10) throw Errors.validation("Too many CloudWatch dimensions");
  for (const dimension of dimensions) {
    if (!DIM_RE.test(dimension.name) || dimension.value.length === 0 || dimension.value.length > 255 || /[\n\r]/u.test(dimension.value)) {
      throw Errors.validation("Invalid CloudWatch dimension");
    }
  }
  const start = Date.parse(input.startTime);
  const end = Date.parse(input.endTime);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
    throw Errors.validation("CloudWatch time range is invalid");
  }
  if (end - start > CLOUD_METRIC_LIMITS.maxWindowMs) {
    throw Errors.validation("CloudWatch time range exceeds the 7 day cap");
  }
  const points = Math.ceil((end - start) / 1000 / input.periodSeconds);
  if (points > CLOUD_METRIC_LIMITS.maxDatapoints) {
    throw Errors.validation("CloudWatch query exceeds the datapoint cap");
  }
  return input;
}
