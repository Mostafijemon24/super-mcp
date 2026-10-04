import { Errors } from "@super-mcp/core";
import type { FederationServerRecord, FederationTask, FederationToolRecord } from "./types.js";

export interface FederationStore {
  insertServer(server: FederationServerRecord): Promise<void>;
  updateServer(server: FederationServerRecord): Promise<void>;
  getServer(organizationId: string, id: string): Promise<FederationServerRecord | undefined>;
  listServers(organizationId: string): Promise<FederationServerRecord[]>;
  insertTool(tool: FederationToolRecord): Promise<void>;
  updateTool(tool: FederationToolRecord): Promise<void>;
  getTool(organizationId: string, id: string): Promise<FederationToolRecord | undefined>;
  toolsForServer(organizationId: string, serverId: string): Promise<FederationToolRecord[]>;
  findTool(organizationId: string, serverId: string, externalName: string): Promise<FederationToolRecord | undefined>;
  putTask(task: FederationTask): Promise<void>;
  getTask(organizationId: string, id: string): Promise<FederationTask | undefined>;
}

export class MemoryFederationStore implements FederationStore {
  readonly servers = new Map<string, FederationServerRecord>();
  readonly tools = new Map<string, FederationToolRecord>();
  readonly tasks = new Map<string, FederationTask>();

  async insertServer(server: FederationServerRecord): Promise<void> {
    this.servers.set(server.id, { ...server, grantedScopes: [...server.grantedScopes], requiredScopes: [...server.requiredScopes] });
  }
  async updateServer(server: FederationServerRecord): Promise<void> {
    const current = this.servers.get(server.id);
    if (!current || current.organizationId !== server.organizationId) throw Errors.notFound("External MCP server not found");
    this.servers.set(server.id, { ...server, grantedScopes: [...server.grantedScopes], requiredScopes: [...server.requiredScopes] });
  }
  async getServer(organizationId: string, id: string): Promise<FederationServerRecord | undefined> {
    const server = this.servers.get(id);
    if (!server || server.organizationId !== organizationId) return undefined;
    return { ...server, grantedScopes: [...server.grantedScopes], requiredScopes: [...server.requiredScopes] };
  }
  async listServers(organizationId: string): Promise<FederationServerRecord[]> {
    return [...this.servers.values()].filter((server) => server.organizationId === organizationId).map((server) => ({ ...server }));
  }
  async insertTool(tool: FederationToolRecord): Promise<void> {
    this.tools.set(tool.id, { ...tool, annotations: { ...tool.annotations }, schema: { ...tool.schema } });
  }
  async updateTool(tool: FederationToolRecord): Promise<void> {
    const current = this.tools.get(tool.id);
    if (!current || current.organizationId !== tool.organizationId) throw Errors.notFound("External MCP tool not found");
    this.tools.set(tool.id, { ...tool, annotations: { ...tool.annotations }, schema: { ...tool.schema } });
  }
  async getTool(organizationId: string, id: string): Promise<FederationToolRecord | undefined> {
    const tool = this.tools.get(id);
    if (!tool || tool.organizationId !== organizationId) return undefined;
    return { ...tool };
  }
  async toolsForServer(organizationId: string, serverId: string): Promise<FederationToolRecord[]> {
    return [...this.tools.values()].filter((tool) => tool.organizationId === organizationId && tool.serverId === serverId).map((tool) => ({ ...tool }));
  }
  async findTool(organizationId: string, serverId: string, externalName: string): Promise<FederationToolRecord | undefined> {
    return [...this.tools.values()].find((tool) => tool.organizationId === organizationId && tool.serverId === serverId && tool.externalName === externalName);
  }
  async putTask(task: FederationTask): Promise<void> {
    this.tasks.set(task.id, { ...task });
  }
  async getTask(organizationId: string, id: string): Promise<FederationTask | undefined> {
    const task = this.tasks.get(id);
    if (!task || task.organizationId !== organizationId) return undefined;
    return { ...task };
  }
}
