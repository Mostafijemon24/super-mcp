import type { Connection, PendingAuthorization } from "./types.js";

/**
 * Persistence boundaries for the connection subsystem. In-memory implementations
 * are provided for development and tests; Postgres-backed implementations arrive
 * in the database phase. All queries are tenant-scoped (§66).
 */
export interface ConnectionStore {
  create(connection: Connection): Promise<void>;
  update(connection: Connection): Promise<void>;
  get(id: string, organizationId: string): Promise<Connection | undefined>;
  listByOrganization(organizationId: string): Promise<Connection[]>;
  listByProvider(organizationId: string, providerId: string): Promise<Connection[]>;
  delete(id: string, organizationId: string): Promise<void>;
}

export interface PendingAuthorizationStore {
  put(pending: PendingAuthorization): Promise<void>;
  take(state: string): Promise<PendingAuthorization | undefined>;
}

export class InMemoryConnectionStore implements ConnectionStore {
  private readonly items = new Map<string, Connection>();

  async create(connection: Connection): Promise<void> {
    this.items.set(connection.id, connection);
  }
  async update(connection: Connection): Promise<void> {
    this.items.set(connection.id, connection);
  }
  async get(id: string, organizationId: string): Promise<Connection | undefined> {
    const c = this.items.get(id);
    return c && c.organizationId === organizationId ? c : undefined;
  }
  async listByOrganization(organizationId: string): Promise<Connection[]> {
    return [...this.items.values()].filter((c) => c.organizationId === organizationId);
  }
  async listByProvider(organizationId: string, providerId: string): Promise<Connection[]> {
    return [...this.items.values()].filter(
      (c) => c.organizationId === organizationId && c.providerId === providerId,
    );
  }
  async delete(id: string, organizationId: string): Promise<void> {
    const c = this.items.get(id);
    if (c && c.organizationId === organizationId) this.items.delete(id);
  }
}

export class InMemoryPendingAuthorizationStore implements PendingAuthorizationStore {
  private readonly items = new Map<string, PendingAuthorization>();

  async put(pending: PendingAuthorization): Promise<void> {
    this.items.set(pending.state, pending);
  }
  /** Single-use: reading consumes the entry to prevent replay (§201). */
  async take(state: string): Promise<PendingAuthorization | undefined> {
    const item = this.items.get(state);
    if (item) this.items.delete(state);
    return item;
  }
}
