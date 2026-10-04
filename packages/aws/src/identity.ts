import { createHash } from "node:crypto";
import { Errors } from "@super-mcp/core";
import { assertKnownRegion } from "./regions.js";
import { parseServiceList, type AwsServiceName } from "./scopes.js";

const ROLE_ARN_RE = /^arn:(aws|aws-cn|aws-us-gov):iam::(\d{12}):role\/[A-Za-z0-9+=,.@_/-]{1,512}$/u;
const EXTERNAL_ID_RE = /^[A-Za-z0-9+=,.@:/-]{2,1224}$/u;

export interface ParsedRoleArn {
  readonly arn: string;
  readonly partition: "aws" | "aws-cn" | "aws-us-gov";
  readonly accountId: string;
  readonly roleName: string;
}

export function parseRoleArn(arn: string): ParsedRoleArn {
  const trimmed = arn.trim();
  const match = ROLE_ARN_RE.exec(trimmed);
  if (!match?.[1] || !match[2]) throw Errors.validation("Invalid IAM role ARN");
  const roleName = trimmed.split(":role/")[1] ?? "";
  return {
    arn: trimmed,
    partition: match[1] as ParsedRoleArn["partition"],
    accountId: match[2],
    roleName,
  };
}

/** Hex external ID derived from the server-side PKCE challenge. AWS rejects `_`. */
export function externalIdFromCodeChallenge(codeChallenge: string): string {
  const b64 = codeChallenge.replace(/-/gu, "+").replace(/_/gu, "/");
  const pad = b64.length % 4 === 0 ? b64 : b64 + "=".repeat(4 - (b64.length % 4));
  const hex = Buffer.from(pad, "base64").toString("hex");
  if (!EXTERNAL_ID_RE.test(hex)) throw Errors.validation("Could not derive an AWS external ID");
  return hex;
}

export function externalIdFromVerifier(codeVerifier: string): string {
  const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return externalIdFromCodeChallenge(challenge);
}

export function assertExternalId(externalId: string): string {
  if (!EXTERNAL_ID_RE.test(externalId)) throw Errors.validation("Invalid AWS external ID");
  return externalId;
}

export interface AwsConnectPayload {
  readonly roleArn: string;
  readonly regions: readonly string[];
  readonly services: readonly AwsServiceName[];
}

export function parseConnectCode(code: string): AwsConnectPayload {
  const trimmed = code.trim();
  let roleArn = trimmed;
  let regions: string[] = [];
  let services: string[] | undefined;
  if (trimmed.startsWith("{")) {
    let body: { roleArn?: unknown; regions?: unknown; services?: unknown };
    try {
      body = JSON.parse(trimmed) as { roleArn?: unknown; regions?: unknown; services?: unknown };
    } catch {
      throw Errors.validation("AWS connect payload is not valid JSON");
    }
    if (typeof body.roleArn !== "string") throw Errors.validation("AWS connect payload requires roleArn");
    roleArn = body.roleArn;
    if (body.regions !== undefined) {
      if (!Array.isArray(body.regions) || body.regions.some((r) => typeof r !== "string")) {
        throw Errors.validation("AWS regions must be a string array");
      }
      regions = body.regions as string[];
    }
    if (body.services !== undefined) {
      if (!Array.isArray(body.services) || body.services.some((s) => typeof s !== "string")) {
        throw Errors.validation("AWS services must be a string array");
      }
      services = body.services as string[];
    }
  }
  parseRoleArn(roleArn);
  for (const region of regions) assertKnownRegion(region);
  let parsedServices: AwsServiceName[];
  try {
    parsedServices = parseServiceList(services);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    throw Errors.validation(message.startsWith("UNKNOWN_SERVICE:") ? `Unknown AWS service: ${message.slice(16)}` : "Invalid AWS services");
  }
  return { roleArn: roleArn.trim(), regions, services: parsedServices };
}

export function sessionName(connectionId: string): string {
  const clean = connectionId.replace(/[^A-Za-z0-9+=,.@-]/gu, "").slice(0, 48);
  const name = `smcp-${clean}`;
  return name.length >= 2 ? name.slice(0, 64) : "smcp-session";
}
