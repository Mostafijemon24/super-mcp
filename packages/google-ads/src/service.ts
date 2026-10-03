import { z } from "zod";
import { ConnectionStatus, Errors } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import type { Connection, ConnectionAccount, ConnectionManager } from "@super-mcp/connections";
import type { GoogleAdsCallContext, GoogleAdsClient } from "./client.js";
import {
  GoogleAdsCustomerResolver,
  type CustomerHierarchy,
  type CustomerNode,
} from "./customer-resolver.js";
import {
  buildReportQuery,
  parseReportResults,
  type ReportQueryInput,
} from "./reporting.js";
import {
  classifyBudgetChange,
  computeBudgetChange,
  loadBudgetGuardrails,
  type BudgetGuardrailConfig,
} from "./budget.js";
import { GA_SCOPES, GOOGLE_ADS_PROVIDER_ID } from "./scopes.js";

/** Google-specific account context persisted in `connection.account`. */
export interface GoogleAdsAccount extends ConnectionAccount {
  readonly customers?: readonly CustomerNode[];
  readonly selectedCustomerId?: string;
  readonly discoveredAt?: string;
}

export interface GoogleAdsSelector {
  readonly connectionId?: string;
  readonly customerId?: string;
}

/** A fully-resolved, ready-to-call target (connection + token + customer). */
export interface ResolvedTarget {
  readonly connection: Connection;
  readonly accessToken: string;
  readonly customer: CustomerNode;
  readonly loginCustomerId?: string;
  readonly scopes: readonly string[];
  readonly callContext: GoogleAdsCallContext;
}

export interface GoogleAdsServiceDeps {
  readonly connections: ConnectionManager;
  readonly client: GoogleAdsClient;
  readonly authz?: AuthorizationService;
  readonly guardrails?: BudgetGuardrailConfig;
  readonly providerId?: string;
}

export const CAMPAIGN_STATUSES = ["ENABLED", "PAUSED", "REMOVED"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

const NUMERIC_ID_RE = /^\d{1,20}$/;

// ── Response schemas (REST JSON is camelCase) ────────────────────────────────

const CampaignRowSchema = z.object({
  campaign: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      name: z.string().optional(),
      status: z.string().optional(),
      advertisingChannelType: z.string().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      resourceName: z.string().optional(),
    })
    .optional(),
  campaignBudget: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      amountMicros: z.union([z.string(), z.number()]).optional(),
    })
    .optional(),
});

const MutateResponseSchema = z.object({
  results: z.array(z.object({ resourceName: z.string().optional() })).optional(),
  partialFailureError: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .passthrough()
    .optional(),
});

function num(v: string | number | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function assertNumericId(id: string, kind: string): string {
  if (!NUMERIC_ID_RE.test(id)) throw Errors.validation(`Malformed ${kind} id '${id}'`);
  return id;
}

/**
 * GoogleAdsService — the server-side brain of the Google Ads vertical.
 *
 * All intelligence (hierarchy resolution, query building, budget math,
 * verification) lives here. The service NEVER trusts a mutation response as proof
 * of success: every mutation is independently re-verified by re-reading live
 * state (§24–§25). It never silently selects a customer (§9).
 */
export class GoogleAdsService {
  private readonly authz: AuthorizationService;
  private readonly resolver: GoogleAdsCustomerResolver;
  private readonly guardrails: BudgetGuardrailConfig;
  private readonly providerId: string;

  constructor(private readonly deps: GoogleAdsServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.resolver = new GoogleAdsCustomerResolver(deps.client);
    this.guardrails = deps.guardrails ?? loadBudgetGuardrails();
    this.providerId = deps.providerId ?? GOOGLE_ADS_PROVIDER_ID;
  }

  // ── Connection lifecycle helpers ──────────────────────────────────────────

  /** List this org's Google Ads connections (sanitized — no tokens). */
  async listConnections(principal: Principal): Promise<
    Array<{ connectionId: string; status: string; displayName?: string; selectedCustomerId?: string }>
  > {
    const conns = await this.deps.connections.listAccounts(principal.organizationId, this.providerId);
    return conns.map((c) => {
      const account = c.account as GoogleAdsAccount | undefined;
      return {
        connectionId: c.id,
        status: c.status,
        ...(account?.displayName ? { displayName: account.displayName } : {}),
        ...(account?.selectedCustomerId ? { selectedCustomerId: account.selectedCustomerId } : {}),
      };
    });
  }

  /**
   * Discover (or refresh) the accessible customer hierarchy for a connection and
   * persist it on the connection's account. Requires a connected connection.
   */
  async discoverAccounts(
    principal: Principal,
    connectionId: string,
  ): Promise<CustomerHierarchy> {
    this.authz.requirePermission(principal, "googleads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const accessToken = await this.deps.connections.getAccessToken(
      connection.id,
      principal.organizationId,
    );
    const hierarchy = await this.resolver.discover(accessToken);
    const prev = connection.account as GoogleAdsAccount | undefined;
    const account: GoogleAdsAccount = {
      accountId: prev?.accountId ?? hierarchy.customers[0]?.id ?? "unresolved",
      ...(prev?.displayName ? { displayName: prev.displayName } : {}),
      customers: hierarchy.customers,
      discoveredAt: new Date().toISOString(),
      ...(prev?.selectedCustomerId ? { selectedCustomerId: prev.selectedCustomerId } : {}),
    };
    await this.deps.connections.updateAccount(
      connection.id,
      principal.organizationId,
      account as unknown as Connection["account"],
    );
    return hierarchy;
  }

  /** Persist the user's explicit customer selection for a connection (§9, §12). */
  async selectCustomer(
    principal: Principal,
    connectionId: string,
    customerId: string,
  ): Promise<{ connectionId: string; selectedCustomerId: string }> {
    this.authz.requirePermission(principal, "googleads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const account = connection.account as GoogleAdsAccount | undefined;
    const hierarchy: CustomerHierarchy = { customers: account?.customers ?? [] };
    // Validate against the known accessible hierarchy (§10) — NOT_FOUND if absent.
    const node = GoogleAdsCustomerResolver.resolveTarget(hierarchy, customerId);
    const next: GoogleAdsAccount = {
      accountId: account?.accountId ?? node.id,
      ...(account?.displayName ? { displayName: account.displayName } : {}),
      ...(account?.customers ? { customers: account.customers } : {}),
      ...(account?.discoveredAt ? { discoveredAt: account.discoveredAt } : {}),
      selectedCustomerId: node.id,
    };
    await this.deps.connections.updateAccount(
      connection.id,
      principal.organizationId,
      next as unknown as Connection["account"],
    );
    return { connectionId: connection.id, selectedCustomerId: node.id };
  }

  async getHierarchy(principal: Principal, connectionId: string): Promise<CustomerHierarchy> {
    this.authz.requirePermission(principal, "googleads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const account = connection.account as GoogleAdsAccount | undefined;
    if (!account?.customers || account.customers.length === 0) {
      return this.discoverAccounts(principal, connectionId);
    }
    return { customers: account.customers };
  }

  // ── Target resolution ─────────────────────────────────────────────────────

  private async requireConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.deps.connections.getConnection(
      connectionId,
      principal.organizationId,
    );
    if (!connection || connection.providerId !== this.providerId) {
      throw Errors.notFound(`Google Ads connection '${connectionId}' not found`);
    }
    if (connection.status !== ConnectionStatus.CONNECTED) {
      if (
        connection.status === ConnectionStatus.REVOKED ||
        connection.status === ConnectionStatus.EXPIRED ||
        connection.status === ConnectionStatus.REAUTH_REQUIRED
      ) {
        throw Errors.connectionRevoked(`Google Ads connection is ${connection.status}`);
      }
      throw Errors.connectionRequired(this.providerId, `Google Ads connection is ${connection.status}`);
    }
    return connection;
  }

  /** Resolve the single Google Ads connection (or require explicit selection). */
  private async resolveConnectionId(
    principal: Principal,
    selector: GoogleAdsSelector,
  ): Promise<Connection> {
    if (selector.connectionId) {
      return this.requireConnection(principal, selector.connectionId);
    }
    const conns = (
      await this.deps.connections.listAccounts(principal.organizationId, this.providerId)
    ).filter((c) => c.status === ConnectionStatus.CONNECTED);
    if (conns.length === 0) {
      throw Errors.connectionRequired(this.providerId, "No connected Google Ads account");
    }
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple Google Ads connections exist; specify connectionId", {
        connectionIds: conns.map((c) => c.id),
      });
    }
    return conns[0]!;
  }

  /**
   * Deterministically resolve the full call target: connection → access token →
   * hierarchy → customer. Never silently guesses a customer (§9, §10).
   */
  async resolveTarget(principal: Principal, selector: GoogleAdsSelector): Promise<ResolvedTarget> {
    const connection = await this.resolveConnectionId(principal, selector);
    const account = connection.account as GoogleAdsAccount | undefined;

    let hierarchy: CustomerHierarchy = { customers: account?.customers ?? [] };
    if (hierarchy.customers.length === 0) {
      hierarchy = await this.discoverAccounts(principal, connection.id);
    }

    const requested = selector.customerId ?? account?.selectedCustomerId;
    const customer = GoogleAdsCustomerResolver.resolveTarget(hierarchy, requested);
    const loginCustomerId = GoogleAdsCustomerResolver.loginCustomerIdFor(customer);

    const accessToken = await this.deps.connections.getAccessToken(
      connection.id,
      principal.organizationId,
    );

    return {
      connection,
      accessToken,
      customer,
      ...(loginCustomerId ? { loginCustomerId } : {}),
      scopes: connection.scopes,
      callContext: {
        accessToken,
        customerId: customer.id,
        ...(loginCustomerId ? { loginCustomerId } : {}),
      },
    };
  }

  private assertScope(target: ResolvedTarget, scope: string): void {
    if (!target.scopes.includes(scope)) {
      throw Errors.scopeRequired([scope]);
    }
  }

  // ── Read operations ───────────────────────────────────────────────────────

  async testConnection(principal: Principal, selector: GoogleAdsSelector): Promise<{
    connected: boolean;
    customerId: string;
    customerName?: string;
    apiVersion: string;
  }> {
    const target = await this.resolveTarget(principal, selector);
    // A real authorized call proves the connection + customer context.
    await this.deps.client.search(target.callContext, "SELECT customer.id FROM customer LIMIT 1");
    return {
      connected: true,
      customerId: target.customer.id,
      ...(target.customer.descriptiveName ? { customerName: target.customer.descriptiveName } : {}),
      apiVersion: this.deps.client.version,
    };
  }

  async listCampaigns(target: ResolvedTarget): Promise<{
    customerId: string;
    campaigns: Array<Record<string, unknown>>;
    requestId?: string;
  }> {
    this.assertScope(target, GA_SCOPES.CAMPAIGN_READ);
    const gaql =
      "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, " +
      "campaign.start_date, campaign.end_date, campaign_budget.id, campaign_budget.amount_micros " +
      "FROM campaign ORDER BY campaign.id";
    const res = await this.deps.client.search(target.callContext, gaql);
    const { rows } = parseReportResults(res.data);
    const campaigns = rows.map((r) => {
      const parsed = CampaignRowSchema.safeParse(r);
      if (!parsed.success) return r;
      const c = parsed.data.campaign;
      const b = parsed.data.campaignBudget;
      return {
        id: c?.id !== undefined ? String(c.id) : undefined,
        name: c?.name,
        status: c?.status,
        channelType: c?.advertisingChannelType,
        startDate: c?.startDate,
        endDate: c?.endDate,
        budgetId: b?.id !== undefined ? String(b.id) : undefined,
        budgetAmountMicros: num(b?.amountMicros),
      };
    });
    return { customerId: target.customer.id, campaigns, ...(res.requestId ? { requestId: res.requestId } : {}) };
  }

  async getCampaign(target: ResolvedTarget, campaignId: string): Promise<Record<string, unknown>> {
    this.assertScope(target, GA_SCOPES.CAMPAIGN_READ);
    const id = assertNumericId(campaignId, "campaign");
    const gaql =
      "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, " +
      "campaign.start_date, campaign.end_date, campaign.resource_name, campaign_budget.id, " +
      `campaign_budget.amount_micros FROM campaign WHERE campaign.id = ${id}`;
    const res = await this.deps.client.search(target.callContext, gaql);
    const { rows } = parseReportResults(res.data);
    const row = rows[0];
    if (!row) throw Errors.notFound(`Campaign '${campaignId}' not found`);
    return row;
  }

  async listAdGroups(target: ResolvedTarget): Promise<{ customerId: string; adGroups: Array<Record<string, unknown>> }> {
    this.assertScope(target, GA_SCOPES.ADGROUP_READ);
    const gaql =
      "SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, campaign.name " +
      "FROM ad_group ORDER BY ad_group.id";
    const res = await this.deps.client.search(target.callContext, gaql);
    return { customerId: target.customer.id, adGroups: parseReportResults(res.data).rows };
  }

  async listKeywords(target: ResolvedTarget): Promise<{ customerId: string; keywords: Array<Record<string, unknown>> }> {
    this.assertScope(target, GA_SCOPES.KEYWORD_READ);
    const gaql =
      "SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, " +
      "ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group.id " +
      "FROM keyword_view ORDER BY ad_group_criterion.criterion_id";
    const res = await this.deps.client.search(target.callContext, gaql);
    return { customerId: target.customer.id, keywords: parseReportResults(res.data).rows };
  }

  async listBudgets(target: ResolvedTarget): Promise<{ customerId: string; budgets: Array<Record<string, unknown>> }> {
    this.assertScope(target, GA_SCOPES.BUDGET_READ);
    const gaql =
      "SELECT campaign_budget.id, campaign_budget.name, campaign_budget.amount_micros, " +
      "campaign_budget.status FROM campaign_budget ORDER BY campaign_budget.id";
    const res = await this.deps.client.search(target.callContext, gaql);
    return { customerId: target.customer.id, budgets: parseReportResults(res.data).rows };
  }

  async runReport(
    target: ResolvedTarget,
    input: ReportQueryInput,
  ): Promise<{ customerId: string; rows: Array<Record<string, unknown>>; nextPageToken?: string; requestId?: string }> {
    this.assertScope(target, GA_SCOPES.REPORTING_READ);
    const { gaql } = buildReportQuery(input);
    const res = await this.deps.client.search(target.callContext, gaql);
    const parsed = parseReportResults(res.data);
    return {
      customerId: target.customer.id,
      rows: parsed.rows,
      ...(parsed.nextPageToken ? { nextPageToken: parsed.nextPageToken } : {}),
      ...(res.requestId ? { requestId: res.requestId } : {}),
    };
  }

  // ── Planning (read-only, read-before-write) ───────────────────────────────

  async planBudgetUpdate(
    target: ResolvedTarget,
    budgetId: string,
    newAmountMicros: number,
  ): Promise<{
    budgetId: string;
    before: { amountMicros: number };
    requested: { amountMicros: number };
    change: ReturnType<typeof computeBudgetChange>;
    assessment: ReturnType<typeof classifyBudgetChange>;
  }> {
    this.assertScope(target, GA_SCOPES.BUDGET_READ);
    const current = await this.readBudget(target, budgetId);
    const change = computeBudgetChange(current.amountMicros, newAmountMicros);
    const assessment = classifyBudgetChange(change, this.guardrails);
    return {
      budgetId,
      before: { amountMicros: current.amountMicros },
      requested: { amountMicros: newAmountMicros },
      change,
      assessment,
    };
  }

  // ── Mutations (independently verified) ────────────────────────────────────

  /** Update a single campaign's status. Mutation — caller gates approval. */
  async updateCampaignStatus(
    target: ResolvedTarget,
    campaignId: string,
    status: CampaignStatus,
  ): Promise<{
    campaignId: string;
    before: { status?: string };
    requested: { status: CampaignStatus };
    resourceName: string;
    requestId?: string;
  }> {
    this.assertScope(target, GA_SCOPES.CAMPAIGN_WRITE);
    const current = await this.readCampaignForMutate(target, campaignId);

    const res = await this.deps.client.mutateCampaigns(
      target.callContext,
      [{ update: { resourceName: current.resourceName, status }, updateMask: "status" }],
      { partialFailure: true },
    );
    const requestId = this.assertMutateOk(res.data, res.requestId, "campaign.update");
    return {
      campaignId,
      before: { ...(current.status ? { status: current.status } : {}) },
      requested: { status },
      resourceName: current.resourceName,
      ...(requestId ? { requestId } : {}),
    };
  }

  /**
   * Update a campaign budget's daily amount. High-risk: reads the current value,
   * computes the change, and enforces the guardrail. An extreme (BLOCKED) change
   * requires an explicit confirmation flag even after approval (§20–§21).
   */
  async updateBudget(
    target: ResolvedTarget,
    budgetId: string,
    newAmountMicros: number,
    options?: { confirmLargeChange?: boolean },
  ): Promise<{
    budgetId: string;
    before: { amountMicros: number };
    requested: { amountMicros: number };
    change: ReturnType<typeof computeBudgetChange>;
    assessment: ReturnType<typeof classifyBudgetChange>;
    resourceName: string;
    requestId?: string;
  }> {
    this.assertScope(target, GA_SCOPES.BUDGET_WRITE);
    if (newAmountMicros < 0) throw Errors.validation("Budget amount must be >= 0");
    const current = await this.readBudget(target, budgetId);
    const change = computeBudgetChange(current.amountMicros, newAmountMicros);
    const assessment = classifyBudgetChange(change, this.guardrails);

    if (assessment.requiresExplicitConfirmation && !options?.confirmLargeChange) {
      throw Errors.approvalRequired(
        "Budget change is extreme and requires explicit confirmation (confirmLargeChange)",
        { risk: assessment.risk, reasons: assessment.reasons, change },
      );
    }

    const res = await this.deps.client.mutateCampaignBudgets(
      target.callContext,
      [
        {
          update: { resourceName: current.resourceName, amountMicros: String(newAmountMicros) },
          updateMask: "amount_micros",
        },
      ],
      { partialFailure: true },
    );
    const requestId = this.assertMutateOk(res.data, res.requestId, "budget.update");
    return {
      budgetId,
      before: { amountMicros: current.amountMicros },
      requested: { amountMicros: newAmountMicros },
      change,
      assessment,
      resourceName: current.resourceName,
      ...(requestId ? { requestId } : {}),
    };
  }

  // ── Independent verification (read-after-write) ───────────────────────────

  async verifyCampaignStatus(
    target: ResolvedTarget,
    campaignId: string,
    expectedStatus: CampaignStatus,
  ): Promise<{ verified: boolean; actual?: string }> {
    const current = await this.readCampaignForMutate(target, campaignId);
    return { verified: current.status === expectedStatus, ...(current.status ? { actual: current.status } : {}) };
  }

  async verifyBudget(
    target: ResolvedTarget,
    budgetId: string,
    expectedAmountMicros: number,
  ): Promise<{ verified: boolean; actualMicros: number }> {
    const current = await this.readBudget(target, budgetId);
    return { verified: current.amountMicros === expectedAmountMicros, actualMicros: current.amountMicros };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async readCampaignForMutate(
    target: ResolvedTarget,
    campaignId: string,
  ): Promise<{ resourceName: string; status?: string }> {
    const id = assertNumericId(campaignId, "campaign");
    const res = await this.deps.client.search(
      target.callContext,
      `SELECT campaign.resource_name, campaign.status FROM campaign WHERE campaign.id = ${id}`,
    );
    const row = parseReportResults(res.data).rows[0];
    const parsed = CampaignRowSchema.safeParse(row);
    const campaign = parsed.success ? parsed.data.campaign : undefined;
    const rn = campaign?.resourceName;
    if (!rn) throw Errors.notFound(`Campaign '${campaignId}' not found`);
    return { resourceName: rn, ...(campaign?.status ? { status: campaign.status } : {}) };
  }

  private async readBudget(
    target: ResolvedTarget,
    budgetId: string,
  ): Promise<{ resourceName: string; amountMicros: number }> {
    const id = assertNumericId(budgetId, "budget");
    const res = await this.deps.client.search(
      target.callContext,
      `SELECT campaign_budget.resource_name, campaign_budget.amount_micros ` +
        `FROM campaign_budget WHERE campaign_budget.id = ${id}`,
    );
    const row = parseReportResults(res.data).rows[0] as
      | { campaignBudget?: { resourceName?: string; amountMicros?: string | number } }
      | undefined;
    const rn = row?.campaignBudget?.resourceName;
    const amount = num(row?.campaignBudget?.amountMicros);
    if (!rn || amount === undefined) throw Errors.notFound(`Budget '${budgetId}' not found`);
    return { resourceName: rn, amountMicros: amount };
  }

  /**
   * A 2xx is NOT proof: inspect the mutate envelope. A partialFailureError or an
   * empty results set means the operation did not apply (§26, §48).
   */
  private assertMutateOk(data: unknown, requestId: string | undefined, op: string): string | undefined {
    const parsed = MutateResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw Errors.remoteError(`Google Ads ${op} returned an unrecognized response`);
    }
    if (parsed.data.partialFailureError) {
      throw Errors.partialFailure(`Google Ads ${op} partially failed`, {
        op,
        ...(requestId ? { googleRequestId: requestId } : {}),
        providerError: parsed.data.partialFailureError.message ?? "partial failure",
      });
    }
    const first = parsed.data.results?.[0];
    if (!first?.resourceName) {
      throw Errors.remoteError(`Google Ads ${op} did not return a mutated resource`, {
        ...(requestId ? { googleRequestId: requestId } : {}),
      });
    }
    return requestId;
  }
}
