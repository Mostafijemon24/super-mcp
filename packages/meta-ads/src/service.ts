import {
  ConnectionStatus,
  Errors,
  classifyFinancialChange,
  computeAmountChange,
  type AmountChange,
  type FinancialGuardrailConfig,
  type FinancialRiskAssessment,
} from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import type { Connection, ConnectionAccount, ConnectionManager } from "@super-mcp/connections";
import type { MetaMarketingClient } from "./client.js";
import { META_ADS_PROVIDER_ID, META_SCOPES } from "./scopes.js";
import { parseBusinesses } from "./business-resolver.js";
import { MetaAdAccountResolver, parseAdAccounts } from "./account-resolver.js";
import { buildInsightsParams, parseInsights, type InsightsQueryInput } from "./insights.js";
import { loadMetaBudgetGuardrails } from "./budget.js";
import { toMinorUnits, parseMinorString } from "./currency.js";
import type {
  MetaAd,
  MetaAdAccount,
  MetaAdSet,
  MetaBudget,
  MetaBusiness,
  MetaCampaign,
  MetaInsightContext,
  MetaInsightRow,
  MetaStatus,
} from "./types.js";

/** Meta-specific account context persisted in `connection.account`. */
export interface MetaAccount extends ConnectionAccount {
  readonly businesses?: readonly MetaBusiness[];
  readonly adAccounts?: readonly MetaAdAccount[];
  readonly selectedAdAccountId?: string;
  readonly discoveredAt?: string;
}

export interface MetaSelector {
  readonly connectionId?: string;
  readonly adAccountId?: string;
}

/** A fully-resolved, ready-to-call target (connection + token + ad account). */
export interface ResolvedTarget {
  readonly connection: Connection;
  readonly accessToken: string;
  readonly adAccount: MetaAdAccount;
  readonly scopes: readonly string[];
}

export interface MetaAdsServiceDeps {
  readonly connections: ConnectionManager;
  readonly client: MetaMarketingClient;
  readonly authz?: AuthorizationService;
  readonly guardrails?: FinancialGuardrailConfig;
  readonly providerId?: string;
}

const NODE_ID_RE = /^\d{1,25}$/u;

function assertNodeId(id: string, kind: string): string {
  if (!NODE_ID_RE.test(id)) throw Errors.validation(`Malformed ${kind} id '${id}'`);
  return id;
}

function normalizeCampaign(raw: Record<string, unknown>): MetaCampaign {
  const daily = parseMinorString(raw.daily_budget);
  const lifetime = parseMinorString(raw.lifetime_budget);
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    status: String(raw.status ?? ""),
    ...(raw.effective_status ? { effectiveStatus: String(raw.effective_status) } : {}),
    ...(raw.objective ? { objective: String(raw.objective) } : {}),
    ...(daily !== undefined ? { dailyBudgetMinor: daily } : {}),
    ...(lifetime !== undefined ? { lifetimeBudgetMinor: lifetime } : {}),
    usesCampaignBudget: daily !== undefined || lifetime !== undefined,
  };
}

function normalizeAdSet(raw: Record<string, unknown>): MetaAdSet {
  const daily = parseMinorString(raw.daily_budget);
  const lifetime = parseMinorString(raw.lifetime_budget);
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    status: String(raw.status ?? ""),
    ...(raw.effective_status ? { effectiveStatus: String(raw.effective_status) } : {}),
    ...(raw.campaign_id ? { campaignId: String(raw.campaign_id) } : {}),
    ...(raw.optimization_goal ? { optimizationGoal: String(raw.optimization_goal) } : {}),
    ...(raw.billing_event ? { billingEvent: String(raw.billing_event) } : {}),
    ...(daily !== undefined ? { dailyBudgetMinor: daily } : {}),
    ...(lifetime !== undefined ? { lifetimeBudgetMinor: lifetime } : {}),
  };
}

function normalizeAd(raw: Record<string, unknown>): MetaAd {
  const creative = raw.creative as { id?: string } | undefined;
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    status: String(raw.status ?? ""),
    ...(raw.effective_status ? { effectiveStatus: String(raw.effective_status) } : {}),
    ...(raw.adset_id ? { adsetId: String(raw.adset_id) } : {}),
    ...(raw.campaign_id ? { campaignId: String(raw.campaign_id) } : {}),
    ...(creative?.id ? { creativeId: String(creative.id) } : {}),
  };
}

/**
 * MetaAdsService — the server-side brain of the Meta Ads vertical.
 *
 * All intelligence (business/account resolution, insights building, budget
 * ownership + math, read-before-write, independent verification) lives here. The
 * service NEVER trusts a mutation response as proof (§28): every mutation is
 * independently re-verified by re-reading live state. It never silently selects a
 * business or ad account (§9, §11).
 */
export class MetaAdsService {
  private readonly authz: AuthorizationService;
  private readonly guardrails: FinancialGuardrailConfig;
  private readonly providerId: string;

  constructor(private readonly deps: MetaAdsServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.guardrails = deps.guardrails ?? loadMetaBudgetGuardrails();
    this.providerId = deps.providerId ?? META_ADS_PROVIDER_ID;
  }

  // ── Connection lifecycle ───────────────────────────────────────────────────

  async listConnections(principal: Principal): Promise<
    Array<{ connectionId: string; status: string; displayName?: string; selectedAdAccountId?: string }>
  > {
    const conns = await this.deps.connections.listAccounts(principal.organizationId, this.providerId);
    return conns.map((c) => {
      const account = c.account as MetaAccount | undefined;
      return {
        connectionId: c.id,
        status: c.status,
        ...(account?.displayName ? { displayName: account.displayName } : {}),
        ...(account?.selectedAdAccountId ? { selectedAdAccountId: account.selectedAdAccountId } : {}),
      };
    });
  }

  /** Discover (or refresh) accessible businesses + ad accounts; persist them. */
  async discoverAssets(
    principal: Principal,
    connectionId: string,
  ): Promise<{ businesses: MetaBusiness[]; adAccounts: MetaAdAccount[] }> {
    this.authz.requirePermission(principal, "metaads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const accessToken = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);

    const businesses = parseBusinesses(
      (await this.deps.client.listBusinesses(accessToken)).data,
      connection.id,
    );
    const adAccounts = parseAdAccounts(
      (await this.deps.client.listAdAccounts(accessToken)).data,
      connection.id,
    );

    const prev = connection.account as MetaAccount | undefined;
    const account: MetaAccount = {
      accountId: prev?.accountId ?? "meta",
      ...(prev?.displayName ? { displayName: prev.displayName } : {}),
      businesses,
      adAccounts,
      discoveredAt: new Date().toISOString(),
      ...(prev?.selectedAdAccountId ? { selectedAdAccountId: prev.selectedAdAccountId } : {}),
    };
    await this.deps.connections.updateAccount(
      connection.id,
      principal.organizationId,
      account as unknown as Connection["account"],
    );
    return { businesses, adAccounts };
  }

  async listBusinesses(principal: Principal, connectionId: string): Promise<MetaBusiness[]> {
    this.authz.requirePermission(principal, "metaads.business.read");
    const connection = await this.requireConnection(principal, connectionId);
    const account = connection.account as MetaAccount | undefined;
    if (account?.businesses && account.businesses.length > 0) return [...account.businesses];
    return (await this.discoverAssets(principal, connectionId)).businesses;
  }

  async listAdAccounts(principal: Principal, connectionId: string): Promise<MetaAdAccount[]> {
    this.authz.requirePermission(principal, "metaads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const account = connection.account as MetaAccount | undefined;
    if (account?.adAccounts && account.adAccounts.length > 0) return [...account.adAccounts];
    return (await this.discoverAssets(principal, connectionId)).adAccounts;
  }

  /** Persist the user's explicit ad-account selection (§11). */
  async selectAdAccount(
    principal: Principal,
    connectionId: string,
    adAccountId: string,
  ): Promise<{ connectionId: string; selectedAdAccountId: string }> {
    this.authz.requirePermission(principal, "metaads.account.read");
    const connection = await this.requireConnection(principal, connectionId);
    const account = connection.account as MetaAccount | undefined;
    const accounts = account?.adAccounts ?? [];
    // Validate against the known accessible set (§52) — NOT_FOUND if absent.
    const acct = MetaAdAccountResolver.resolveTarget(accounts, adAccountId);
    const next: MetaAccount = {
      accountId: account?.accountId ?? "meta",
      ...(account?.displayName ? { displayName: account.displayName } : {}),
      ...(account?.businesses ? { businesses: account.businesses } : {}),
      ...(account?.adAccounts ? { adAccounts: account.adAccounts } : {}),
      ...(account?.discoveredAt ? { discoveredAt: account.discoveredAt } : {}),
      selectedAdAccountId: acct.id,
    };
    await this.deps.connections.updateAccount(
      connection.id,
      principal.organizationId,
      next as unknown as Connection["account"],
    );
    return { connectionId: connection.id, selectedAdAccountId: acct.id };
  }

  // ── Target resolution ──────────────────────────────────────────────────────

  private async requireConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.deps.connections.getConnection(connectionId, principal.organizationId);
    if (!connection || connection.providerId !== this.providerId) {
      throw Errors.notFound(`Meta Ads connection '${connectionId}' not found`);
    }
    if (connection.status !== ConnectionStatus.CONNECTED) {
      if (
        connection.status === ConnectionStatus.REVOKED ||
        connection.status === ConnectionStatus.EXPIRED ||
        connection.status === ConnectionStatus.REAUTH_REQUIRED
      ) {
        throw Errors.connectionRevoked(`Meta Ads connection is ${connection.status}`);
      }
      throw Errors.connectionRequired(this.providerId, `Meta Ads connection is ${connection.status}`);
    }
    return connection;
  }

  private async resolveConnection(principal: Principal, selector: MetaSelector): Promise<Connection> {
    if (selector.connectionId) return this.requireConnection(principal, selector.connectionId);
    const conns = (await this.deps.connections.listAccounts(principal.organizationId, this.providerId)).filter(
      (c) => c.status === ConnectionStatus.CONNECTED,
    );
    if (conns.length === 0) throw Errors.connectionRequired(this.providerId, "No connected Meta Ads account");
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple Meta Ads connections exist; specify connectionId", {
        connectionIds: conns.map((c) => c.id),
      });
    }
    return conns[0]!;
  }

  /**
   * Deterministically resolve the full call target: connection → token → ad
   * account. Never silently guesses an ad account (§11).
   */
  async resolveTarget(principal: Principal, selector: MetaSelector): Promise<ResolvedTarget> {
    const connection = await this.resolveConnection(principal, selector);
    const account = connection.account as MetaAccount | undefined;

    let accounts = account?.adAccounts ?? [];
    if (accounts.length === 0) {
      accounts = (await this.discoverAssets(principal, connection.id)).adAccounts;
    }
    const requested = selector.adAccountId ?? account?.selectedAdAccountId;
    const adAccount = MetaAdAccountResolver.resolveTarget(accounts, requested);

    const accessToken = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);
    return { connection, accessToken, adAccount, scopes: connection.scopes };
  }

  private assertScope(target: ResolvedTarget, scope: string): void {
    if (!target.scopes.includes(scope)) throw Errors.scopeRequired([scope]);
  }

  /** Validate that a node belongs to the resolved ad account (IDOR — §52). */
  private assertBelongsToAccount(target: ResolvedTarget, accountIdOnNode: unknown, kind: string): void {
    if (accountIdOnNode === undefined || accountIdOnNode === null) return;
    const bare = String(accountIdOnNode).startsWith("act_")
      ? String(accountIdOnNode).slice(4)
      : String(accountIdOnNode);
    if (bare !== target.adAccount.id) {
      throw Errors.notFound(`${kind} is not part of ad account ${target.adAccount.actId}`);
    }
  }

  // ── Reads ──────────────────────────────────────────────────────────────────

  async testConnection(principal: Principal, selector: MetaSelector): Promise<{
    connected: boolean;
    adAccountId: string;
    adAccountName: string;
    currency: string;
    apiVersion: string;
  }> {
    const target = await this.resolveTarget(principal, selector);
    // A real authorized call proves token + account accessibility (§45).
    const res = await this.deps.client.getAdAccount(target.accessToken, target.adAccount.actId);
    const d = res.data as { account_status?: number };
    void d;
    return {
      connected: true,
      adAccountId: target.adAccount.id,
      adAccountName: target.adAccount.name,
      currency: target.adAccount.currency,
      apiVersion: this.deps.client.version,
    };
  }

  async getAdAccount(target: ResolvedTarget): Promise<MetaAdAccount> {
    this.assertScope(target, META_SCOPES.ACCOUNT_READ);
    return target.adAccount;
  }

  async listCampaigns(target: ResolvedTarget): Promise<{ adAccountId: string; campaigns: MetaCampaign[]; fbtraceId?: string }> {
    this.assertScope(target, META_SCOPES.CAMPAIGN_READ);
    const res = await this.deps.client.listCampaigns(target.accessToken, target.adAccount.actId);
    return {
      adAccountId: target.adAccount.id,
      campaigns: res.data.map(normalizeCampaign),
      ...(res.fbtraceId ? { fbtraceId: res.fbtraceId } : {}),
    };
  }

  /**
   * Resolve a campaign by NAME with strict fidelity (§19, §70). Zero matches →
   * NOT_FOUND; multiple matches → REQUIRES_INPUT with concrete candidates. The AI
   * must never silently pick one of several same-named campaigns.
   */
  async findCampaignByName(target: ResolvedTarget, name: string): Promise<MetaCampaign> {
    const { campaigns } = await this.listCampaigns(target);
    const matches = campaigns.filter((c) => c.name === name);
    if (matches.length === 0) throw Errors.notFound(`No campaign named '${name}'`);
    if (matches.length > 1) {
      throw Errors.requiresInput(`Multiple campaigns named '${name}'; specify campaignId`, {
        campaigns: matches.map((c) => ({ campaignId: c.id, name: c.name, status: c.status })),
      });
    }
    return matches[0]!;
  }

  async getCampaign(target: ResolvedTarget, campaignId: string): Promise<MetaCampaign> {
    this.assertScope(target, META_SCOPES.CAMPAIGN_READ);
    const id = assertNodeId(campaignId, "campaign");
    const res = await this.deps.client.getCampaign(target.accessToken, id);
    const raw = res.data as Record<string, unknown>;
    if (!raw.id) throw Errors.notFound(`Campaign '${campaignId}' not found`);
    this.assertBelongsToAccount(target, raw.account_id, "Campaign");
    return normalizeCampaign(raw);
  }

  async listAdSets(target: ResolvedTarget): Promise<{ adAccountId: string; adSets: MetaAdSet[] }> {
    this.assertScope(target, META_SCOPES.ADSET_READ);
    const res = await this.deps.client.listAdSets(target.accessToken, target.adAccount.actId);
    return { adAccountId: target.adAccount.id, adSets: res.data.map(normalizeAdSet) };
  }

  async getAdSet(target: ResolvedTarget, adsetId: string): Promise<MetaAdSet> {
    this.assertScope(target, META_SCOPES.ADSET_READ);
    const id = assertNodeId(adsetId, "adset");
    const res = await this.deps.client.getAdSet(target.accessToken, id);
    const raw = res.data as Record<string, unknown>;
    if (!raw.id) throw Errors.notFound(`Ad set '${adsetId}' not found`);
    this.assertBelongsToAccount(target, raw.account_id, "Ad set");
    return normalizeAdSet(raw);
  }

  async listAds(target: ResolvedTarget): Promise<{ adAccountId: string; ads: MetaAd[] }> {
    this.assertScope(target, META_SCOPES.AD_READ);
    const res = await this.deps.client.listAds(target.accessToken, target.adAccount.actId);
    return { adAccountId: target.adAccount.id, ads: res.data.map(normalizeAd) };
  }

  async getAd(target: ResolvedTarget, adId: string): Promise<MetaAd> {
    this.assertScope(target, META_SCOPES.AD_READ);
    const id = assertNodeId(adId, "ad");
    const res = await this.deps.client.getAd(target.accessToken, id);
    const raw = res.data as Record<string, unknown>;
    if (!raw.id) throw Errors.notFound(`Ad '${adId}' not found`);
    this.assertBelongsToAccount(target, raw.account_id, "Ad");
    return normalizeAd(raw);
  }

  // ── Insights ───────────────────────────────────────────────────────────────

  async queryInsights(
    target: ResolvedTarget,
    objectId: string | undefined,
    input: InsightsQueryInput,
  ): Promise<{ rows: MetaInsightRow[]; context: MetaInsightContext; fbtraceId?: string }> {
    this.assertScope(target, META_SCOPES.INSIGHTS_READ);
    const { params, context } = buildInsightsParams(input);

    // Default object is the resolved ad account; an explicit object id must belong
    // to the account (validated by reading it) to prevent cross-account reporting.
    let targetObject = target.adAccount.actId;
    if (objectId) {
      const id = assertNodeId(objectId, "object");
      // Validate ownership depending on level.
      if (input.level === "campaign") await this.getCampaign(target, id);
      else if (input.level === "adset") await this.getAdSet(target, id);
      else if (input.level === "ad") await this.getAd(target, id);
      targetObject = id;
    }

    const res = await this.deps.client.getInsights(target.accessToken, targetObject, params);
    const rows = parseInsights(res.data);
    const insightContext: MetaInsightContext = {
      level: input.level,
      ...(context.datePreset ? { datePreset: context.datePreset } : {}),
      ...(context.since ? { since: context.since } : {}),
      ...(context.until ? { until: context.until } : {}),
      ...(input.breakdowns ? { breakdowns: input.breakdowns } : {}),
      accountId: target.adAccount.id,
      currency: target.adAccount.currency,
      note:
        "Metrics depend on attribution window, level, breakdowns and objective; values are not directly comparable across different query contexts.",
    };
    return { rows, context: insightContext, ...(res.fbtraceId ? { fbtraceId: res.fbtraceId } : {}) };
  }

  // ── Budget ownership resolution (§22) ──────────────────────────────────────

  /**
   * Resolve where a budget actually lives. Prefers an explicit ad set, then an
   * explicit campaign. A campaign that holds no budget means the budget is managed
   * at the ad-set level (and vice-versa) — the caller is told, never guessed for.
   */
  async resolveBudget(
    target: ResolvedTarget,
    ref: { campaignId?: string; adsetId?: string },
  ): Promise<MetaBudget> {
    this.assertScope(target, META_SCOPES.CAMPAIGN_READ);
    if (ref.adsetId) {
      const adset = await this.getAdSet(target, ref.adsetId);
      if (adset.dailyBudgetMinor === undefined && adset.lifetimeBudgetMinor === undefined) {
        throw Errors.requiresInput(
          "This ad set has no budget of its own; its campaign manages the budget (CBO). Specify campaignId.",
          { adsetId: adset.id, campaignId: adset.campaignId },
        );
      }
      return {
        level: "ADSET",
        ownerId: adset.id,
        ownerType: "adset",
        currency: target.adAccount.currency,
        ...(adset.dailyBudgetMinor !== undefined ? { dailyMinor: adset.dailyBudgetMinor } : {}),
        ...(adset.lifetimeBudgetMinor !== undefined ? { lifetimeMinor: adset.lifetimeBudgetMinor } : {}),
      };
    }
    if (ref.campaignId) {
      const campaign = await this.getCampaign(target, ref.campaignId);
      if (!campaign.usesCampaignBudget) {
        throw Errors.requiresInput(
          "This campaign does not hold the budget; its ad sets do. Specify adsetId.",
          { campaignId: campaign.id },
        );
      }
      return {
        level: "CAMPAIGN",
        ownerId: campaign.id,
        ownerType: "campaign",
        currency: target.adAccount.currency,
        ...(campaign.dailyBudgetMinor !== undefined ? { dailyMinor: campaign.dailyBudgetMinor } : {}),
        ...(campaign.lifetimeBudgetMinor !== undefined ? { lifetimeMinor: campaign.lifetimeBudgetMinor } : {}),
      };
    }
    throw Errors.validation("Specify campaignId or adsetId to resolve the budget owner");
  }

  // ── Planning (read-only, §18) ──────────────────────────────────────────────

  planCampaign(
    target: ResolvedTarget,
    input: {
      objective?: string;
      name?: string;
      dailyBudget?: number;
      notes?: string;
    },
  ): Record<string, unknown> {
    this.assertScope(target, META_SCOPES.CAMPAIGN_READ);
    const required = ["objective", "name", "dailyBudget", "audience", "placements", "creative", "conversionEvent"];
    const provided = {
      ...(input.objective ? { objective: input.objective } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.dailyBudget !== undefined ? { dailyBudget: input.dailyBudget } : {}),
    };
    const missing = required.filter((f) => !(f in provided));
    return {
      adAccountId: target.adAccount.id,
      currency: target.adAccount.currency,
      proposed: provided,
      missingRequiredInput: missing,
      budgetStrategy:
        input.dailyBudget !== undefined
          ? `Daily budget ${input.dailyBudget} ${target.adAccount.currency} (campaign-level CBO suggested)`
          : "unknown — requires input",
      risks: [
        "No campaign is created by this tool; this is a plan only.",
        "Audience, placements, creative and conversion event must be explicitly supplied before creation.",
      ],
      requiresApproval: true,
      verificationStrategy:
        "On future creation, re-read the created campaign/ad set/ad and confirm status, budget and configuration before reporting success.",
      executable: false,
    };
  }

  async planBudgetUpdate(
    target: ResolvedTarget,
    ref: { campaignId?: string; adsetId?: string },
    newDailyBudget: number,
  ): Promise<{
    owner: MetaBudget;
    before: { dailyMinor?: number };
    requested: { dailyMinor: number; currency: string };
    change: AmountChange;
    assessment: FinancialRiskAssessment;
  }> {
    const owner = await this.resolveBudget(target, ref);
    const currency = owner.currency;
    const newMinor = toMinorUnits(newDailyBudget, currency);
    const oldMinor = owner.dailyMinor ?? 0;
    const change = computeAmountChange(oldMinor, newMinor);
    const assessment = classifyFinancialChange(change, this.guardrails);
    return {
      owner,
      before: { ...(owner.dailyMinor !== undefined ? { dailyMinor: owner.dailyMinor } : {}) },
      requested: { dailyMinor: newMinor, currency },
      change,
      assessment,
    };
  }

  // ── Mutations (independently verified) ─────────────────────────────────────

  async updateCampaignStatus(
    target: ResolvedTarget,
    campaignId: string,
    status: MetaStatus,
  ): Promise<{ campaignId: string; before: { status: string }; requested: { status: MetaStatus }; fbtraceId?: string }> {
    this.assertScope(target, META_SCOPES.CAMPAIGN_WRITE);
    const current = await this.getCampaign(target, campaignId); // read-before-write + IDOR check
    const res = await this.deps.client.updateNode(target.accessToken, current.id, { status });
    this.assertMutateOk(res.data, "campaign.update");
    return {
      campaignId: current.id,
      before: { status: current.status },
      requested: { status },
      ...(res.fbtraceId ? { fbtraceId: res.fbtraceId } : {}),
    };
  }

  async updateAdSetStatus(
    target: ResolvedTarget,
    adsetId: string,
    status: MetaStatus,
  ): Promise<{ adsetId: string; before: { status: string }; requested: { status: MetaStatus }; fbtraceId?: string }> {
    this.assertScope(target, META_SCOPES.ADSET_WRITE);
    const current = await this.getAdSet(target, adsetId); // read-before-write + IDOR check
    const res = await this.deps.client.updateNode(target.accessToken, current.id, { status });
    this.assertMutateOk(res.data, "adset.update");
    return {
      adsetId: current.id,
      before: { status: current.status },
      requested: { status },
      ...(res.fbtraceId ? { fbtraceId: res.fbtraceId } : {}),
    };
  }

  /**
   * Update a daily budget (§23). High-risk: resolves ownership, reads the current
   * value, computes the change, enforces the guardrail, then mutates the OWNING
   * node (campaign for CBO, else ad set). An extreme (BLOCKED) change requires an
   * explicit confirmation flag even after approval.
   */
  async updateBudget(
    target: ResolvedTarget,
    ref: { campaignId?: string; adsetId?: string },
    newDailyBudget: number,
    options?: { confirmLargeChange?: boolean },
  ): Promise<{
    owner: MetaBudget;
    before: { dailyMinor: number };
    requested: { dailyMinor: number; currency: string };
    change: AmountChange;
    assessment: FinancialRiskAssessment;
    fbtraceId?: string;
  }> {
    this.assertScope(target, META_SCOPES.BUDGET_WRITE);
    const owner = await this.resolveBudget(target, ref);
    if (owner.dailyMinor === undefined) {
      // Only daily-budget updates are supported in Phase 11 (§20–§21 narrow surface).
      throw Errors.capabilityNotSupported(
        "This target uses a lifetime budget; daily budget update is not supported in this phase",
      );
    }
    const currency = owner.currency;
    const newMinor = toMinorUnits(newDailyBudget, currency);
    const change = computeAmountChange(owner.dailyMinor, newMinor);
    const assessment = classifyFinancialChange(change, this.guardrails);

    if (assessment.requiresExplicitConfirmation && !options?.confirmLargeChange) {
      throw Errors.approvalRequired(
        "Budget change is extreme and requires explicit confirmation (confirmLargeChange)",
        { risk: assessment.risk, reasons: assessment.reasons, change },
      );
    }

    const res = await this.deps.client.updateNode(target.accessToken, owner.ownerId, {
      daily_budget: String(newMinor),
    });
    this.assertMutateOk(res.data, "budget.update");
    return {
      owner,
      before: { dailyMinor: owner.dailyMinor },
      requested: { dailyMinor: newMinor, currency },
      change,
      assessment,
      ...(res.fbtraceId ? { fbtraceId: res.fbtraceId } : {}),
    };
  }

  // ── Independent verification (read-after-write, §28) ───────────────────────

  async verifyCampaignStatus(
    target: ResolvedTarget,
    campaignId: string,
    expected: MetaStatus,
  ): Promise<{ verified: boolean; actual: string; verificationState: "VERIFIED" | "FAILED" }> {
    const current = await this.getCampaign(target, campaignId);
    const verified = current.status === expected;
    return { verified, actual: current.status, verificationState: verified ? "VERIFIED" : "FAILED" };
  }

  async verifyAdSetStatus(
    target: ResolvedTarget,
    adsetId: string,
    expected: MetaStatus,
  ): Promise<{ verified: boolean; actual: string; verificationState: "VERIFIED" | "FAILED" }> {
    const current = await this.getAdSet(target, adsetId);
    const verified = current.status === expected;
    return { verified, actual: current.status, verificationState: verified ? "VERIFIED" : "FAILED" };
  }

  async verifyBudget(
    target: ResolvedTarget,
    ref: { campaignId?: string; adsetId?: string },
    expectedMinor: number,
  ): Promise<{ verified: boolean; actualMinor?: number; verificationState: "VERIFIED" | "FAILED" }> {
    const owner = await this.resolveBudget(target, ref);
    const verified = owner.dailyMinor === expectedMinor;
    return {
      verified,
      ...(owner.dailyMinor !== undefined ? { actualMinor: owner.dailyMinor } : {}),
      verificationState: verified ? "VERIFIED" : "FAILED",
    };
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** A 2xx is NOT proof: a Graph write echoes the mutated id (§28). */
  private assertMutateOk(data: unknown, op: string): void {
    const d = data as { id?: string; success?: boolean } | undefined;
    if (!d || (d.id === undefined && d.success !== true)) {
      throw Errors.remoteError(`Meta ${op} did not acknowledge the mutation`);
    }
  }
}
