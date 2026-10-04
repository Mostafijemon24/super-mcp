import { randomUUID } from "node:crypto";
import { Errors } from "@super-mcp/core";
import { assertTransition } from "./state.js";
import {
  DEPLOYMENT_PROVIDER,
  type DeploymentBinding,
  type DeploymentRecord,
  type DeploymentStatus,
  type DeploymentVerification,
} from "./types.js";

export interface NewBinding {
  readonly organizationId: string;
  readonly name: string;
  readonly environment: DeploymentBinding["environment"];
  readonly githubConnectionId: string;
  readonly githubRepositoryId: string;
  readonly githubRepositoryFullName: string;
  readonly githubInstallationId: string;
  readonly awsConnectionId: string;
  readonly awsAccountId: string;
  readonly awsRegion: string;
  readonly ecsClusterArn: string;
  readonly ecsServiceArn: string;
  readonly ecrRepositoryArn: string;
  readonly taskDefinitionFamily: string;
  readonly containerName: string;
  readonly createdBy: string;
}

export interface NewDeployment {
  readonly id: string;
  readonly organizationId: string;
  readonly bindingId: string;
  readonly actorId: string;
  readonly environment: DeploymentRecord["environment"];
  readonly commitSha: string;
  readonly workflowRunId?: string;
  readonly currentTaskDefinition: string;
  readonly targetTaskDefinition: string;
  readonly targetImageDigest: string;
  readonly awsAccountId: string;
  readonly awsRegion: string;
  readonly ecsClusterArn: string;
  readonly ecsServiceArn: string;
  readonly approvalId?: string;
  readonly idempotencyKey: string;
}

export interface DeploymentPatch {
  readonly verification?: DeploymentVerification;
  readonly failureCode?: string;
  readonly failureReason?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

export interface StoreScope {
  readonly organizationId: string;
  readonly userId: string;
}

export interface DeploymentStore {
  createBinding(scope: StoreScope, input: NewBinding, now: string): Promise<DeploymentBinding>;
  getBinding(scope: StoreScope, id: string): Promise<DeploymentBinding | undefined>;
  listBindings(scope: StoreScope): Promise<DeploymentBinding[]>;
  renameBinding(scope: StoreScope, id: string, name: string, now: string): Promise<DeploymentBinding | undefined>;
  disableBinding(scope: StoreScope, id: string, now: string): Promise<DeploymentBinding | undefined>;
  findByIdempotency(scope: StoreScope, key: string): Promise<DeploymentRecord | undefined>;
  getDeployment(scope: StoreScope, id: string): Promise<DeploymentRecord | undefined>;
  insertDeployment(scope: StoreScope, input: NewDeployment, now: string): Promise<{ row: DeploymentRecord; created: boolean }>;
  transition(
    scope: StoreScope,
    id: string,
    from: DeploymentStatus,
    to: DeploymentStatus,
    patch: DeploymentPatch,
    now: string,
  ): Promise<DeploymentRecord | undefined>;
  acquireLock(scope: StoreScope, key: string, deploymentId: string, nowMs: number, ttlMs: number): Promise<boolean>;
  releaseLock(scope: StoreScope, key: string, deploymentId: string): Promise<void>;
  appendEvent(scope: StoreScope, deploymentId: string, bindingId: string, status: string, now: string): Promise<void>;
}

const LOCK_PREFIX = "lock:";

/** Process-independent only when backed by Postgres. This store is for tests. */
export class MemoryDeploymentStore implements DeploymentStore {
  private readonly bindings = new Map<string, DeploymentBinding>();
  private readonly deployments = new Map<string, DeploymentRecord>();
  private readonly locks = new Map<string, { organizationId: string; deploymentId: string; expiresAt: number }>();
  readonly events: { organizationId: string; deploymentId: string; status: string }[] = [];

  async createBinding(_scope: StoreScope, input: NewBinding, now: string): Promise<DeploymentBinding> {
    for (const binding of this.bindings.values()) {
      if (binding.organizationId === input.organizationId && binding.name === input.name) {
        throw Errors.conflict("A deployment binding with that name already exists");
      }
    }
    const row: DeploymentBinding = {
      ...input,
      id: randomUUID(),
      provider: DEPLOYMENT_PROVIDER,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    this.bindings.set(row.id, row);
    return row;
  }

  async getBinding(scope: StoreScope, id: string): Promise<DeploymentBinding | undefined> {
    const row = this.bindings.get(id);
    return row?.organizationId === scope.organizationId ? row : undefined;
  }

  async listBindings(scope: StoreScope): Promise<DeploymentBinding[]> {
    return [...this.bindings.values()].filter((row) => row.organizationId === scope.organizationId);
  }

  async renameBinding(scope: StoreScope, id: string, name: string, now: string): Promise<DeploymentBinding | undefined> {
    const row = await this.getBinding(scope, id);
    if (!row) return undefined;
    for (const other of this.bindings.values()) {
      if (other.organizationId === scope.organizationId && other.name === name && other.id !== id) {
        throw Errors.conflict("A deployment binding with that name already exists");
      }
    }
    const next = { ...row, name, updatedAt: now };
    this.bindings.set(id, next);
    return next;
  }

  async disableBinding(scope: StoreScope, id: string, now: string): Promise<DeploymentBinding | undefined> {
    const row = await this.getBinding(scope, id);
    if (!row) return undefined;
    const next = { ...row, active: false, updatedAt: now };
    this.bindings.set(id, next);
    return next;
  }

  async findByIdempotency(scope: StoreScope, key: string): Promise<DeploymentRecord | undefined> {
    return [...this.deployments.values()].find(
      (row) => row.organizationId === scope.organizationId && row.idempotencyKey === key,
    );
  }

  async getDeployment(scope: StoreScope, id: string): Promise<DeploymentRecord | undefined> {
    const row = this.deployments.get(id);
    return row?.organizationId === scope.organizationId ? row : undefined;
  }

  async insertDeployment(scope: StoreScope, input: NewDeployment, now: string): Promise<{ row: DeploymentRecord; created: boolean }> {
    const existing = await this.findByIdempotency(scope, input.idempotencyKey);
    if (existing) return { row: existing, created: false };
    const row: DeploymentRecord = {
      ...input,
      status: "APPROVED",
      createdAt: now,
    };
    this.deployments.set(row.id, row);
    return { row, created: true };
  }

  async transition(
    scope: StoreScope,
    id: string,
    from: DeploymentStatus,
    to: DeploymentStatus,
    patch: DeploymentPatch,
    now: string,
  ): Promise<DeploymentRecord | undefined> {
    const row = await this.getDeployment(scope, id);
    if (!row || row.status !== from) return undefined;
    assertTransition(from, to);
    const next: DeploymentRecord = {
      ...row,
      ...patch,
      status: to,
      ...(to === "DEPLOYED" || to === "VERIFICATION_FAILED" || to === "FAILED" || to === "CONFLICT"
        ? { completedAt: patch.completedAt ?? now }
        : {}),
    };
    this.deployments.set(id, next);
    return next;
  }

  async acquireLock(scope: StoreScope, key: string, deploymentId: string, nowMs: number, ttlMs: number): Promise<boolean> {
    const namespaced = `${LOCK_PREFIX}${key}`;
    const current = this.locks.get(namespaced);
    if (current && current.expiresAt > nowMs && current.deploymentId !== deploymentId) return false;
    this.locks.set(namespaced, { organizationId: scope.organizationId, deploymentId, expiresAt: nowMs + ttlMs });
    return true;
  }

  async releaseLock(scope: StoreScope, key: string, deploymentId: string): Promise<void> {
    const namespaced = `${LOCK_PREFIX}${key}`;
    const current = this.locks.get(namespaced);
    if (current && current.organizationId === scope.organizationId && current.deploymentId === deploymentId) {
      this.locks.delete(namespaced);
    }
  }

  async appendEvent(scope: StoreScope, deploymentId: string, _bindingId: string, status: string, _now: string): Promise<void> {
    this.events.push({ organizationId: scope.organizationId, deploymentId, status });
  }
}
