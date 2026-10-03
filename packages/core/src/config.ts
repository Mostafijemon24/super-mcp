import { AppError } from "./errors.js";

/**
 * Minimal, dependency-free environment reader with validation.
 * Fails fast and loudly on misconfiguration rather than silently defaulting
 * security-critical values.
 */
export interface EnvSource {
  readonly [key: string]: string | undefined;
}

export class Env {
  constructor(private readonly source: EnvSource = process.env) {}

  string(key: string, fallback?: string): string {
    const v = this.source[key];
    if (v === undefined || v === "") {
      if (fallback !== undefined) return fallback;
      throw new AppError("VALIDATION", `Missing required environment variable: ${key}`);
    }
    return v;
  }

  optional(key: string): string | undefined {
    const v = this.source[key];
    return v === undefined || v === "" ? undefined : v;
  }

  number(key: string, fallback?: number): number {
    const raw = this.source[key];
    if (raw === undefined || raw === "") {
      if (fallback !== undefined) return fallback;
      throw new AppError("VALIDATION", `Missing required numeric env variable: ${key}`);
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      throw new AppError("VALIDATION", `Env variable ${key} must be a number, got: ${raw}`);
    }
    return n;
  }

  boolean(key: string, fallback = false): boolean {
    const raw = this.source[key];
    if (raw === undefined || raw === "") return fallback;
    return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
  }
}

export const env = new Env();
