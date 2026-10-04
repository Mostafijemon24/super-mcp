import { Errors } from "@super-mcp/core";
import type { ExecutionRow, StoredPlan } from "./types.js";

export interface PlannerStore {
  insert(plan: StoredPlan): Promise<void>;
  update(plan: StoredPlan): Promise<void>;
  get(organizationId: string, id: string): Promise<StoredPlan | undefined>;
  addExecution(row: ExecutionRow): Promise<void>;
  countExecuting(organizationId: string): Promise<number>;
  tryLock(organizationId: string, resourceKey: string, planId: string): Promise<boolean>;
  unlock(organizationId: string, resourceKey: string, planId: string): Promise<void>;
}

export class MemoryPlannerStore implements PlannerStore {
  readonly plans = new Map<string, StoredPlan>();
  readonly executions: ExecutionRow[] = [];
  private readonly locks = new Map<string, string>();

  async insert(plan: StoredPlan): Promise<void> {
    this.plans.set(plan.id, clone(plan));
  }

  async update(plan: StoredPlan): Promise<void> {
    const current = this.plans.get(plan.id);
    if (!current || current.organizationId !== plan.organizationId) throw Errors.notFound("Plan not found");
    this.plans.set(plan.id, clone(plan));
  }

  async get(organizationId: string, id: string): Promise<StoredPlan | undefined> {
    const plan = this.plans.get(id);
    if (!plan || plan.organizationId !== organizationId) return undefined;
    return clone(plan);
  }

  async addExecution(row: ExecutionRow): Promise<void> {
    this.executions.push({ ...row });
  }

  async countExecuting(organizationId: string): Promise<number> {
    return [...this.plans.values()].filter((plan) => plan.organizationId === organizationId && plan.state === "EXECUTING").length;
  }

  async tryLock(organizationId: string, resourceKey: string, planId: string): Promise<boolean> {
    const key = `${organizationId}:${resourceKey}`;
    const owner = this.locks.get(key);
    if (owner && owner !== planId) return false;
    this.locks.set(key, planId);
    return true;
  }

  async unlock(organizationId: string, resourceKey: string, planId: string): Promise<void> {
    const key = `${organizationId}:${resourceKey}`;
    if (this.locks.get(key) === planId) this.locks.delete(key);
  }
}

function clone(plan: StoredPlan): StoredPlan {
  return {
    ...plan,
    lineageHashes: [...plan.lineageHashes],
    constraints: { ...plan.constraints },
    steps: plan.steps.map((step) => ({ ...step, dependencies: [...step.dependencies], input: { ...step.input }, ...(step.result ? { result: { ...step.result } } : {}) })),
  };
}
