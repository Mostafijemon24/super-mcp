import { permissionsForRole, type Role } from "@super-mcp/authorization";
import type { Database } from "@super-mcp/database";
import type { Clock } from "./clock.js";
import type { ControlPlane } from "./service.js";
import type { ExecutionEffect, ExecutionRecord } from "./types.js";

const ROLES = ["OWNER", "ADMIN", "MANAGER", "OPERATOR", "DEVELOPER", "VIEWER"] as const;

export interface WorkerProcessHealth {
  readonly alive: boolean;
  readonly workerId: string;
  readonly lastHeartbeatAt: string | null;
  readonly activeExecutions: number;
  readonly claims: number;
  readonly fatalError: string | null;
}

export class ProviderNotConfiguredEffect implements ExecutionEffect {
  async perform(): Promise<{ sent: boolean; verified: boolean; unknown: boolean }> {
    throw new Error("PROVIDER_NOT_CONFIGURED");
  }
}

export interface WorkerRuntimeOptions {
  readonly plane: ControlPlane;
  readonly clock: Clock;
  readonly workerId: string;
  readonly pollIntervalMs: number;
  readonly concurrency: number;
  readonly discoverOrganization: (nowIso: string) => Promise<string | undefined>;
  readonly database?: Database;
  readonly healthFile?: string;
  readonly close?: () => Promise<void>;
}

/**
 * Production worker loop. Tenant identity comes from the queued execution.
 * No organization, user, provider, or tool is hardcoded here.
 */
export class WorkerRuntime {
  private stopping = false;
  private alive = false;
  private activeExecutions = 0;
  private claims = 0;
  private fatalError: string | null = null;
  private lastHeartbeatAt: string | null = null;
  private cancelSleep: (() => void) | undefined;

  constructor(private readonly options: WorkerRuntimeOptions) {}

  health(): WorkerProcessHealth {
    return {
      alive: this.alive && !this.stopping,
      workerId: this.options.workerId,
      lastHeartbeatAt: this.lastHeartbeatAt,
      activeExecutions: this.activeExecutions,
      claims: this.claims,
      fatalError: this.fatalError,
    };
  }

  stop(): void {
    this.stopping = true;
    this.cancelSleep?.();
  }

  async run(): Promise<void> {
    this.alive = true;
    await this.publish();
    try {
      while (!this.stopping) {
        await this.step();
        if (this.stopping) break;
        await this.sleep();
      }
    } finally {
      this.alive = false;
      await this.publish();
      await this.options.close?.();
    }
  }

  async step(): Promise<void> {
    if (this.stopping) return;
    let organizationId: string | undefined;
    try {
      organizationId = await this.options.discoverOrganization(this.options.clock.iso());
      this.fatalError = null;
    } catch {
      this.fatalError = "DATABASE_UNAVAILABLE";
      await this.publish();
      return;
    }
    if (!organizationId || this.stopping) {
      await this.publish();
      return;
    }
    const worker = this.options.plane.createWorker({
      workerId: this.options.workerId,
      organizationId,
    });
    for (let slot = 0; slot < this.options.concurrency; slot += 1) {
      if (this.stopping) break;
      let claimed: ExecutionRecord | undefined;
      try {
        claimed = await this.options.plane.claim(worker);
      } catch (error) {
        this.noteFailure(error);
        break;
      }
      if (!claimed) break;
      this.claims += 1;
      this.lastHeartbeatAt = this.options.clock.iso();
      if (claimed.state !== "CLAIMED") break;
      this.activeExecutions += 1;
      await this.publish();
      try {
        await this.prepare(claimed);
        if (this.stopping) break;
        await this.options.plane.execute(worker, claimed.id, claimed.fencingToken);
        this.fatalError = null;
      } catch (error) {
        this.noteFailure(error);
      } finally {
        this.activeExecutions = Math.max(0, this.activeExecutions - 1);
        this.lastHeartbeatAt = this.options.plane.workers.get(worker.workerId)?.heartbeatAt ?? this.lastHeartbeatAt;
      }
    }
    await this.publish();
  }

  private async prepare(row: ExecutionRecord): Promise<void> {
    this.options.plane.adoptSubmittedFacts(row);
    const database = this.options.database;
    if (!database || this.options.plane.hasActor(row.actorId)) return;
    const membership = await database.withTenant(
      { organizationId: row.organizationId, userId: row.actorId },
      (db) => db.query<{ role: string }>(
        `SELECT role FROM memberships
         WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [row.organizationId, row.actorId],
      ),
    );
    const role = membership[0]?.role;
    if (!role || !isRole(role)) return;
    this.options.plane.rememberActor(row.actorId, permissionsForRole(role));
  }

  private noteFailure(error: unknown): void {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code === "LEASE_FENCED") return;
    this.fatalError = code || "WORKER_FAILED";
  }

  private sleep(): Promise<void> {
    if (this.options.pollIntervalMs <= 0 || this.stopping) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.options.pollIntervalMs);
      this.cancelSleep = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async publish(): Promise<void> {
    const file = this.options.healthFile;
    if (!file) return;
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, `${JSON.stringify(this.health())}\n`, { mode: 0o600 });
  }
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function bindWorkerSignals(
  runtime: WorkerRuntime,
  emitter: { on(event: "SIGTERM" | "SIGINT", listener: () => void): void },
): void {
  const stop = (): void => runtime.stop();
  emitter.on("SIGTERM", stop);
  emitter.on("SIGINT", stop);
}
