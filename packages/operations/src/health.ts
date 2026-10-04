export type HealthState = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "RECOVERING";

export interface HealthInput {
  readonly processAlive: boolean;
  readonly database: boolean;
  readonly queue: boolean;
  readonly configValid: boolean;
  readonly secretProvider: boolean;
  readonly optionalProvidersMissing: boolean;
  readonly degraded: boolean;
  readonly recovering: boolean;
}

export interface HealthReport {
  readonly liveness: "ok" | "down";
  readonly readiness: "ready" | "unavailable";
  readonly state: HealthState;
}

/**
 * Liveness is process health. Readiness is whether the control plane can
 * safely accept work. Missing optional provider credentials do not fail readiness.
 */
export function assessHealth(input: HealthInput): HealthReport {
  if (!input.processAlive) {
    return { liveness: "down", readiness: "unavailable", state: "UNAVAILABLE" };
  }
  const ready = input.database && input.queue && input.configValid && input.secretProvider;
  if (!ready) return { liveness: "ok", readiness: "unavailable", state: "UNAVAILABLE" };
  if (input.recovering) return { liveness: "ok", readiness: "ready", state: "RECOVERING" };
  if (input.degraded) return { liveness: "ok", readiness: "ready", state: "DEGRADED" };
  return { liveness: "ok", readiness: "ready", state: "HEALTHY" };
}
