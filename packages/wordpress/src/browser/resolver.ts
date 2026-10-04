import { Errors } from "@super-mcp/core";

/**
 * API-first route for one WordPress operation.
 *
 * A typed API capability that the connection advertises is always preferred.
 * Browser fallback runs only when that capability was never advertised and the
 * operation explicitly allows it. A missing API scope is not a fallback: the
 * browser must not perform a privileged operation the API refused.
 */
export type ExecutionMode = "API" | "BROWSER";

export interface ApiCapability {
  readonly capability: string;
  readonly scope: string;
}

export interface OperationSpec {
  readonly operation: string;
  readonly api?: ApiCapability;
  readonly browser: boolean;
  readonly mutation: boolean;
  readonly risk: "READ" | "HIGH";
}

export const WORDPRESS_BROWSER_OPERATIONS: readonly OperationSpec[] = [
  { operation: "wordpress.browser.connection.test", api: { capability: "site.info", scope: "wp.site.read" }, browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.dashboard.read", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.plugins.list", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.plugins.inspect", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.plugins.update", browser: true, mutation: true, risk: "HIGH" },
  { operation: "wordpress.browser.themes.list", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.themes.inspect", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.themes.update", browser: true, mutation: true, risk: "HIGH" },
  { operation: "wordpress.browser.settings.read", browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.site.health.read", api: { capability: "health.check", scope: "wp.health.read" }, browser: true, mutation: false, risk: "READ" },
  { operation: "wordpress.browser.operation.verify", browser: true, mutation: false, risk: "READ" },
];

const FORBIDDEN_OPERATIONS = [
  "wordpress.browser.plugins.install",
  "wordpress.browser.plugins.delete",
  "wordpress.browser.themes.install",
  "wordpress.browser.themes.delete",
  "wordpress.browser.themes.activate",
  "wordpress.browser.settings.update",
  "wordpress.browser.users.create",
  "wordpress.browser.users.delete",
  "wordpress.browser.users.reset_password",
  "wordpress.browser.files.edit",
  "wordpress.browser.database.query",
  "wordpress.browser.cron.run",
] as const;

export interface RouteInput {
  readonly operation: string;
  readonly capabilities: readonly string[];
  readonly scopes: readonly string[];
  readonly browserFallback: boolean;
}

export interface RoutePlan {
  readonly operation: string;
  readonly mode: ExecutionMode;
  readonly reason: string;
  readonly risk: "READ" | "HIGH";
  readonly mutation: boolean;
}

export function operationSpec(operation: string): OperationSpec | undefined {
  return WORDPRESS_BROWSER_OPERATIONS.find((spec) => spec.operation === operation);
}

export function routeWordPressOperation(input: RouteInput): RoutePlan {
  if ((FORBIDDEN_OPERATIONS as readonly string[]).includes(input.operation)) {
    throw Errors.capabilityNotSupported(`WordPress operation '${input.operation}' is not available`);
  }
  const spec = operationSpec(input.operation);
  if (!spec) throw Errors.capabilityNotSupported(`WordPress operation '${input.operation}' is not available`);
  if (spec.api && input.capabilities.includes(spec.api.capability)) {
    if (!input.scopes.includes(spec.api.scope)) {
      throw Errors.scopeRequired([spec.api.scope], `WordPress API scope '${spec.api.scope}' is required`);
    }
    return {
      operation: spec.operation,
      mode: "API",
      reason: "typed API capability available",
      risk: spec.risk,
      mutation: spec.mutation,
    };
  }
  if (spec.browser && input.browserFallback) {
    return {
      operation: spec.operation,
      mode: "BROWSER",
      reason: spec.api
        ? "API capability unavailable; browser fallback permitted"
        : "no typed API capability; browser fallback permitted",
      risk: spec.risk,
      mutation: spec.mutation,
    };
  }
  throw Errors.capabilityNotSupported(`WordPress operation '${input.operation}' is not available`);
}

/** API verification is usable only when the connector advertised it and the scope is held. */
export function healthVerificationAvailable(capabilities: readonly string[], scopes: readonly string[]): boolean {
  return capabilities.includes("health.check") && scopes.includes("wp.health.read");
}
