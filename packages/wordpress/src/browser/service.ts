import type { Principal } from "@super-mcp/authorization";
import type { BrowserLimits, BrowserService } from "@super-mcp/browser";
import { originMatches, parseOriginRule, sanitizeUrl } from "@super-mcp/browser";
import { AppError, Errors, prefixedId, toAppError } from "@super-mcp/core";
import { summarizeHealth } from "../diagnosis.js";
import type { WordPressService } from "../service.js";
import {
  assertAdminPage,
  countNamed,
  looksLikeAdmin,
  parseHealth,
  parseNotices,
  parsePlugins,
  parseSettings,
  parseThemes,
  uniqueBySlug,
  type PluginRow,
  type ThemeRow,
} from "./admin.js";
import {
  healthVerificationAvailable,
  routeWordPressOperation,
  type ExecutionMode,
  type RoutePlan,
} from "./resolver.js";

const ROUTES = {
  dashboard: "wp-admin/",
  plugins: "wp-admin/plugins.php",
  themes: "wp-admin/themes.php",
  settings: "wp-admin/options-general.php",
  health: "wp-admin/site-health.php",
} as const;

const CALLER_URL_FIELDS = ["adminUrl", "siteUrl", "url", "script", "selector", "css", "javascript"] as const;

export interface WordPressBrowserAudit {
  readonly organizationId: string;
  readonly actorId: string;
  readonly connectionId: string;
  readonly operationId: string;
  readonly operation: string;
  readonly executionMode?: ExecutionMode;
  readonly target?: string;
  readonly currentState?: string;
  readonly requestedState?: string;
  readonly policyDecision: "ALLOW" | "BLOCK";
  readonly approvalId?: string;
  readonly verificationState?: string;
  readonly result: "SUCCESS" | "FAILURE";
  readonly failureCode?: string;
  readonly timestamp: string;
}

export interface WordPressOperationApproval {
  readonly approved?: boolean;
  readonly approvalId?: string;
  readonly connectionId?: string;
  readonly operation?: string;
  readonly executionMode?: string;
  readonly target?: string;
  readonly currentVersion?: string;
  readonly targetVersion?: string;
  readonly origin?: string;
}

export interface WordPressOperationRecord {
  readonly operationId: string;
  readonly organizationId: string;
  readonly connectionId: string;
  readonly sessionId?: string;
  readonly operation: string;
  readonly executionMode?: ExecutionMode;
  readonly state: string;
  readonly states: readonly string[];
  readonly target?: string;
  readonly route?: string;
  readonly expectedVersion?: string;
  readonly verification?: string;
  readonly failureCode?: string;
}

export interface WordPressBrowserOptions {
  readonly wordpress: WordPressService;
  readonly browser: BrowserService;
  readonly browserFallback?: boolean;
  /** Global browser origins. The WordPress site origin is intersected with this list and never widens it. */
  readonly globalOrigins?: readonly string[];
  /** Test harness only. Production wiring must leave this unset. */
  readonly harnessHosts?: readonly string[];
  readonly limits?: Partial<BrowserLimits>;
  readonly auditor?: { record(event: WordPressBrowserAudit): Promise<void> };
}

interface PageView {
  readonly url?: string;
  readonly title?: string;
  readonly text: string;
  readonly elements: readonly { role?: string; accessibleName?: string }[];
}

interface OpenPage {
  readonly sessionId: string;
  readonly pageId: string;
  readonly origin: string;
  readonly view: PageView;
}

/**
 * Typed WordPress admin operations.
 *
 * The Phase 8 connector is used whenever it advertises the capability. The
 * Phase 16 browser runs only as an explicit fallback, inside one ephemeral
 * session bound to the connection's canonical origin.
 */
export class WordPressBrowserOperations {
  readonly auditEvents: WordPressBrowserAudit[] = [];
  readonly operations = new Map<string, WordPressOperationRecord>();
  mutationCount = 0;

  private readonly completed = new Map<string, Record<string, unknown>>();
  private readonly inflight = new Set<string>();
  private readonly bindings = new Map<string, { organizationId: string; connectionId: string; origin: string }>();
  private readonly fallback: boolean;
  private readonly globalOrigins: readonly string[];
  private readonly harnessHosts: readonly string[];
  private readonly limits: Partial<BrowserLimits> | undefined;
  private retainedSessionId: string | undefined;

  constructor(private readonly options: WordPressBrowserOptions) {
    this.fallback = options.browserFallback !== false;
    this.globalOrigins = options.globalOrigins ?? [];
    this.harnessHosts = options.harnessHosts ?? [];
    this.limits = options.limits;
  }

  async connectionTest(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.connection.test", input, async (resolved, plan) => {
      if (plan.mode === "API") {
        const tested = await this.options.wordpress.testConnection(principal, { connectionId: resolved.connection.id });
        return { connected: tested.connected, site: tested.site, verification: "WORDPRESS_API" };
      }
      const opened = await this.browse(principal, resolved, ROUTES.dashboard);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { connected: true, outcome: "wordpress_admin", verification: "BROWSER" };
      });
    });
  }

  async dashboard(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.dashboard.read", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.dashboard);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { notices: parseNotices(view.text), verification: "BROWSER" };
      });
    });
  }

  async pluginsList(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.plugins.list", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.plugins);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { plugins: parsePlugins(view.text), verification: "BROWSER" };
      });
    });
  }

  async pluginsInspect(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const slug = slugOf(input.plugin);
    return this.read(principal, "wordpress.browser.plugins.inspect", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.plugins);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { plugin: uniqueBySlug(parsePlugins(view.text), slug), verification: "BROWSER" };
      });
    });
  }

  async themesList(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.themes.list", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.themes);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { themes: parseThemes(view.text), verification: "BROWSER" };
      });
    });
  }

  async themesInspect(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const slug = slugOf(input.theme);
    return this.read(principal, "wordpress.browser.themes.inspect", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.themes);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { theme: uniqueBySlug(parseThemes(view.text), slug), verification: "BROWSER" };
      });
    });
  }

  async settingsRead(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.settings.read", input, async (resolved) => {
      const opened = await this.browse(principal, resolved, ROUTES.settings);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { settings: parseSettings(view.text), verification: "BROWSER" };
      });
    });
  }

  async healthRead(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.read(principal, "wordpress.browser.site.health.read", input, async (resolved, plan) => {
      if (plan.mode === "API") {
        const health = await this.options.wordpress.getHealth(resolved);
        return { health, summary: summarizeHealth(health), verification: "WORDPRESS_API" };
      }
      const opened = await this.browse(principal, resolved, ROUTES.health);
      return this.withPage(principal, opened, async (view) => {
        this.requireAdmin(view);
        return { health: parseHealth(view.text), verification: "BROWSER" };
      });
    });
  }

  async pluginsUpdate(
    principal: Principal,
    input: Record<string, unknown>,
    approval?: WordPressOperationApproval,
  ): Promise<Record<string, unknown>> {
    return this.update(principal, "wordpress.browser.plugins.update", "plugin", input, approval, ROUTES.plugins, parsePlugins);
  }

  async themesUpdate(
    principal: Principal,
    input: Record<string, unknown>,
    approval?: WordPressOperationApproval,
  ): Promise<Record<string, unknown>> {
    return this.update(principal, "wordpress.browser.themes.update", "theme", input, approval, ROUTES.themes, parseThemes);
  }

  async verify(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    rejectCaller(input);
    const operationId = typeof input.operationId === "string" ? input.operationId : "";
    const stored = this.operations.get(operationId);
    if (!stored || stored.organizationId !== principal.organizationId) {
      throw Errors.notFound("WordPress operation not found");
    }
    if (input.sessionId !== undefined) this.rejectSession(principal, input.sessionId, stored.connectionId);
    if (stored.state === "HUMAN_ACTION_REQUIRED") {
      throw Errors.browserHumanActionRequired("WordPress requires a human authentication step");
    }
    const resolved = await this.options.wordpress.resolveConnection(principal, { connectionId: stored.connectionId });
    if (stored.executionMode === "API" || healthVerificationAvailable(resolved.capabilities, resolved.scopes)) {
      const health = await this.options.wordpress.getHealth(resolved);
      if (health.checks.some((check) => check.status === "FAIL")) {
        throw Errors.verificationFailed("WordPress API verification failed", { reason: "api_health" });
      }
      return {
        operationId: stored.operationId,
        operation: stored.operation,
        executionMode: stored.executionMode,
        state: "COMPLETED",
        verified: true,
        verification: "WORDPRESS_API",
        provenance: {
          requested: stored.operation,
          execution: stored.executionMode,
          provider: stored.executionMode === "API" ? "wordpress" : "browser",
          verification: "WORDPRESS_API",
        },
      };
    }
    if (!stored.route || !stored.target) {
      return { operationId, executionMode: stored.executionMode, state: stored.state, verified: stored.state === "COMPLETED", verification: stored.verification ?? "BROWSER" };
    }
    const opened = await this.browse(principal, resolved, stored.route);
    return this.withPage(principal, opened, async (view) => {
      assertAdminPage(view, "verify");
      const rows = stored.route === ROUTES.themes ? parseThemes(view.text) : parsePlugins(view.text);
      const row = uniqueBySlug(rows, stored.target!);
      if (stored.expectedVersion && row.version !== stored.expectedVersion) {
        throw Errors.verificationFailed("WordPress target no longer matches the completed operation", { reason: "version" });
      }
      return {
        operationId: stored.operationId,
        operation: stored.operation,
        executionMode: "BROWSER" as const,
        state: "COMPLETED",
        verified: true,
        target: row,
        verification: "BROWSER",
        provenance: { requested: stored.operation, execution: "BROWSER", provider: "browser", verification: "BROWSER" },
      };
    });
  }

  private async update<T extends PluginRow | ThemeRow>(
    principal: Principal,
    operation: string,
    kind: "plugin" | "theme",
    input: Record<string, unknown>,
    approval: WordPressOperationApproval | undefined,
    route: string,
    parse: (text: string) => T[],
  ): Promise<Record<string, unknown>> {
    rejectCaller(input);
    const slug = slugOf(input[kind]);
    const resolved = await this.options.wordpress.resolveConnection(principal, { connectionId: stringField(input.connectionId) });
    this.rejectSession(principal, input.sessionId, resolved.connection.id);
    const plan = this.plan(operation, resolved.capabilities, resolved.scopes);
    if (plan.mode !== "BROWSER") {
      throw Errors.capabilityNotSupported(`WordPress operation '${operation}' has no browser fallback`);
    }
    const requested = typeof approval?.targetVersion === "string" ? approval.targetVersion : undefined;
    const cacheKey = `${principal.organizationId}:${resolved.connection.id}:${operation}:${slug}:${approval?.currentVersion ?? ""}:${requested ?? ""}`;
    const cached = this.completed.get(cacheKey);
    if (cached) {
      this.bindApproval(approval, {
        connectionId: resolved.connection.id,
        operation,
        target: slug,
        origin: this.canonical(resolved.siteUrl).origin,
        currentVersion: String(approval?.currentVersion ?? ""),
        ...(requested ? { targetVersion: requested } : {}),
      });
      return cached;
    }
    const release = this.claim(`${principal.organizationId}:${resolved.connection.id}`);
    const operationId = prefixedId("wpop");
    const states = ["PLANNED", "BROWSER_SELECTED"];
    let sessionId: string | undefined;
    let keep = false;
    try {
      const site = this.canonical(resolved.siteUrl);
      this.bindApproval(approval, {
        connectionId: resolved.connection.id,
        operation,
        target: slug,
        origin: site.origin,
        currentVersion: String(approval?.currentVersion ?? ""),
        ...(requested ? { targetVersion: requested } : {}),
      });
      states.push("APPROVED", "EXECUTING");
      const opened = await this.browse(principal, resolved, route);
      sessionId = opened.sessionId;
      assertAdminPage(opened.view, "read");
      const before = uniqueBySlug(parse(opened.view.text), slug);
      if (approval?.currentVersion !== before.version) {
        throw Errors.conflict("Approval snapshot does not match the current WordPress target");
      }
      if (requested && before.targetVersion && requested !== before.targetVersion) {
        throw Errors.conflict("Approval snapshot does not match the current WordPress target");
      }
      if (!before.updateAvailable) {
        states.push("VERIFYING", "COMPLETED");
        const result = this.envelope(operationId, operation, plan, "COMPLETED", {
          target: slug,
          previousVersion: before.version,
          version: before.version,
          active: before.active,
          activated: false,
          verification: "BROWSER",
          verificationState: "NO_UPDATE_REQUIRED",
          state: "COMPLETED",
          states,
        });
        this.remember(principal, operationId, operation, resolved.connection.id, states, "COMPLETED", {
          target: slug,
          route,
          expectedVersion: before.version,
          verification: "BROWSER",
          executionMode: "BROWSER",
        });
        this.completed.set(cacheKey, result);
        await this.audit(principal, operationId, operation, "BROWSER", "ALLOW", "SUCCESS", { target: slug, currentState: before.version, approvalId: approval?.approvalId, verificationState: "NO_UPDATE_REQUIRED" });
        return result;
      }
      const button = kind === "plugin" ? `Update plugin ${slug}` : `Update theme ${slug}`;
      if (countNamed(opened.view.elements, "button", button) !== 1) {
        throw Errors.requiresInput(`WordPress update action for '${slug}' is not uniquely identified`);
      }
      this.mutationCount += 1;
      await this.options.browser.click(
        principal,
        {
          sessionId: opened.sessionId,
          pageId: opened.pageId,
          element: { role: "button", name: button },
          approval: {
            sessionId: opened.sessionId,
            pageId: opened.pageId,
            action: "click",
            origin: opened.origin,
            risk: "HIGH",
            target: button,
          },
        },
        true,
      );
      states.push("VERIFYING");
      const fresh = viewOf(await this.options.browser.getPage(principal, opened.sessionId, opened.pageId));
      assertAdminPage(fresh, "verify");
      const after = uniqueBySlug(parse(fresh.text), slug);
      if (after.version === before.version) {
        throw Errors.verificationFailed("WordPress target version did not change", { reason: "unchanged" });
      }
      if (requested && after.version !== requested) {
        throw Errors.verificationFailed("WordPress target version does not match the approved version", { reason: "version" });
      }
      if (after.active !== before.active) {
        throw Errors.verificationFailed("WordPress activation state changed during update", { reason: "activation" });
      }
      let verification = "BROWSER";
      if (healthVerificationAvailable(resolved.capabilities, resolved.scopes)) {
        const health = await this.options.wordpress.getHealth(resolved);
        if (health.checks.some((check) => check.status === "FAIL")) {
          throw Errors.verificationFailed("WordPress API verification failed", { reason: "api_health" });
        }
        verification = "WORDPRESS_API";
      }
      states.push("COMPLETED");
      const result = this.envelope(operationId, operation, plan, "COMPLETED", {
        target: slug,
        previousVersion: before.version,
        version: after.version,
        active: after.active,
        activated: false,
        verification,
        verificationState: "VERIFIED",
        state: "COMPLETED",
        states,
        approvalId: approval?.approvalId,
      });
      this.remember(principal, operationId, operation, resolved.connection.id, states, "COMPLETED", {
        target: slug,
        route,
        expectedVersion: after.version,
        verification,
        executionMode: "BROWSER",
        sessionId,
      });
      this.completed.set(cacheKey, result);
      await this.audit(principal, operationId, operation, "BROWSER", "ALLOW", "SUCCESS", {
        target: slug,
        currentState: before.version,
        requestedState: after.version,
        approvalId: approval?.approvalId,
        verificationState: "VERIFIED",
      });
      return result;
    } catch (error) {
      const app = toAppError(error);
      if (app.code === "BROWSER_HUMAN_ACTION_REQUIRED") keep = true;
      const state = operationState(app);
      states.push(state);
      this.remember(principal, operationId, operation, resolved.connection.id, states, state, {
        target: slug,
        route,
        executionMode: "BROWSER",
        failureCode: app.code,
        ...(sessionId ? { sessionId } : {}),
      });
      await this.audit(principal, operationId, operation, "BROWSER", "BLOCK", "FAILURE", {
        target: slug,
        approvalId: approval?.approvalId,
        failureCode: app.code,
        verificationState: state,
      });
      throw app;
    } finally {
      if (sessionId && !keep) await this.closeQuiet(principal, sessionId);
      release();
    }
  }

  private async read(
    principal: Principal,
    operation: string,
    input: Record<string, unknown>,
    run: (
      resolved: Awaited<ReturnType<WordPressService["resolveConnection"]>>,
      plan: RoutePlan,
    ) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    rejectCaller(input);
    const resolved = await this.options.wordpress.resolveConnection(principal, { connectionId: stringField(input.connectionId) });
    this.rejectSession(principal, input.sessionId, resolved.connection.id);
    const plan = this.plan(operation, resolved.capabilities, resolved.scopes);
    const operationId = prefixedId("wpop");
    const selected = plan.mode === "API" ? "API_SELECTED" : "BROWSER_SELECTED";
    try {
      const payload = await run(resolved, plan);
      const result = this.envelope(operationId, operation, plan, "COMPLETED", { ...payload, state: "COMPLETED", states: ["PLANNED", selected, "EXECUTING", "COMPLETED"] });
      this.remember(principal, operationId, operation, resolved.connection.id, ["PLANNED", selected, "COMPLETED"], "COMPLETED", {
        executionMode: plan.mode,
        verification: typeof payload.verification === "string" ? payload.verification : undefined,
      });
      await this.audit(principal, operationId, operation, plan.mode, "ALLOW", "SUCCESS", {
        verificationState: typeof payload.verification === "string" ? payload.verification : undefined,
      });
      return result;
    } catch (error) {
      const app = toAppError(error);
      const state = operationState(app);
      this.remember(principal, operationId, operation, resolved.connection.id, ["PLANNED", selected, state], state, {
        executionMode: plan.mode,
        failureCode: app.code,
        ...(this.retainedSessionId ? { sessionId: this.retainedSessionId } : {}),
      });
      await this.audit(principal, operationId, operation, plan.mode, "BLOCK", "FAILURE", { failureCode: app.code, verificationState: state });
      throw app;
    }
  }

  private async withPage(
    principal: Principal,
    opened: OpenPage,
    run: (view: PageView) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    let keep = false;
    try {
      return await run(opened.view);
    } catch (error) {
      if (toAppError(error).code === "BROWSER_HUMAN_ACTION_REQUIRED") {
        keep = true;
        this.retainedSessionId = opened.sessionId;
      }
      throw error;
    } finally {
      if (!keep) await this.closeQuiet(principal, opened.sessionId);
    }
  }

  private async browse(
    principal: Principal,
    resolved: Awaited<ReturnType<WordPressService["resolveConnection"]>>,
    route: string,
  ): Promise<OpenPage> {
    const site = this.canonical(resolved.siteUrl);
    const profileId = `wp${resolved.connection.id.replace(/-/g, "")}`;
    this.options.browser.registerProfile({
      id: profileId,
      allowedOrigins: [site.origin],
      allowDownloads: false,
      allowUploads: false,
      allowPopups: false,
      ...(this.limits ? { limits: this.limits } : {}),
      ...(this.harnessHosts.length > 0 ? { internalAllowHosts: [...this.harnessHosts] } : {}),
    });
    const created = await this.options.browser.createSession(principal, profileId);
    const sessionId = String(created.sessionId);
    this.bindings.set(sessionId, {
      organizationId: principal.organizationId,
      connectionId: resolved.connection.id,
      origin: site.origin,
    });
    const listed = await this.options.browser.listPages(principal, sessionId);
    const pageId = firstPage(listed);
    const viewed = await this.options.browser.navigate(principal, {
      sessionId,
      pageId,
      url: adminUrl(site, route),
    });
    return { sessionId, pageId, origin: site.origin, view: viewOf(viewed) };
  }

  private requireAdmin(view: PageView): void {
    assertAdminPage(view, "read");
    if (!looksLikeAdmin(view)) throw Errors.capabilityNotSupported("The page is not WordPress Admin");
  }

  private canonical(siteUrl: string): URL {
    let url: URL;
    try {
      url = new URL(siteUrl);
    } catch {
      throw Errors.browserNavigationBlocked("WordPress site URL is invalid");
    }
    if (url.username || url.password) throw Errors.browserNavigationBlocked("WordPress site URL cannot include credentials");
    if (url.protocol !== "https:") throw Errors.browserNavigationBlocked("WordPress browser sessions require HTTPS");
    if (this.globalOrigins.length > 0) {
      const rules = this.globalOrigins.map((origin) => parseOriginRule(origin));
      if (!rules.some((rule) => originMatches(url, rule))) {
        throw Errors.browserOriginBlocked("WordPress origin is outside the browser policy");
      }
    }
    return url;
  }

  private plan(operation: string, capabilities: readonly string[], scopes: readonly string[]): RoutePlan {
    return routeWordPressOperation({ operation, capabilities, scopes, browserFallback: this.fallback });
  }

  private rejectSession(principal: Principal, sessionId: unknown, connectionId: string): void {
    if (sessionId === undefined) return;
    if (typeof sessionId !== "string" || sessionId.length === 0) throw Errors.blocked("Browser session is not reusable");
    const bound = this.bindings.get(sessionId);
    if (!bound || bound.organizationId !== principal.organizationId) throw Errors.notFound("Browser session not found");
    if (bound.connectionId !== connectionId) throw Errors.conflict("Browser session is bound to a different WordPress site");
    throw Errors.conflict("WordPress browser sessions are not reusable");
  }

  private bindApproval(
    approval: WordPressOperationApproval | undefined,
    expected: {
      connectionId: string;
      operation: string;
      target: string;
      origin: string;
      currentVersion: string;
      targetVersion?: string;
    },
  ): void {
    if (!approval?.approved) throw Errors.approvalRequired("WordPress browser mutation requires approval");
    if (approval.connectionId !== expected.connectionId) throw Errors.conflict("Approval is bound to a different WordPress connection");
    if (approval.operation !== expected.operation) throw Errors.conflict("Approval is bound to a different WordPress operation");
    if (approval.executionMode !== "BROWSER") throw Errors.conflict("Approval is bound to a different execution mode");
    if (approval.target !== expected.target) throw Errors.conflict("Approval is bound to a different WordPress target");
    if (approval.origin !== expected.origin) throw Errors.conflict("Approval is bound to a different WordPress origin");
    if (!approval.currentVersion || approval.currentVersion !== expected.currentVersion) {
      throw Errors.conflict("Approval snapshot does not match the current WordPress target");
    }
    if (expected.targetVersion && approval.targetVersion !== expected.targetVersion) {
      throw Errors.conflict("Approval snapshot does not match the current WordPress target");
    }
  }

  private claim(key: string): () => void {
    if (this.inflight.has(key)) throw Errors.conflict("A WordPress mutation is already running for this site");
    this.inflight.add(key);
    return () => this.inflight.delete(key);
  }

  private remember(
    principal: Principal,
    operationId: string,
    operation: string,
    connectionId: string,
    states: readonly string[],
    state: string,
    extra: Omit<Partial<WordPressOperationRecord>, "operationId" | "organizationId" | "connectionId" | "operation" | "state" | "states">,
  ): void {
    this.operations.set(operationId, {
      operationId,
      organizationId: principal.organizationId,
      connectionId,
      operation,
      state,
      states,
      ...extra,
    });
  }

  private envelope(operationId: string, operation: string, plan: RoutePlan, state: string, payload: Record<string, unknown>): Record<string, unknown> {
    const verification = typeof payload.verification === "string" ? payload.verification : "NONE";
    const provider = plan.mode === "API" ? "wordpress" : "browser";
    return {
      operationId,
      operation,
      executionMode: plan.mode,
      reason: plan.reason,
      state,
      provider,
      provenance: {
        requested: operation,
        execution: plan.mode,
        provider,
        verification,
      },
      ...payload,
    };
  }

  private async audit(
    principal: Principal,
    operationId: string,
    operation: string,
    executionMode: ExecutionMode,
    policyDecision: "ALLOW" | "BLOCK",
    result: "SUCCESS" | "FAILURE",
    extra: Omit<Partial<WordPressBrowserAudit>, "organizationId" | "actorId" | "connectionId" | "operationId" | "operation" | "executionMode" | "policyDecision" | "result" | "timestamp"> & { connectionId?: string },
  ): Promise<void> {
    const connectionId = extra.connectionId ?? this.operations.get(operationId)?.connectionId ?? "";
    const event: WordPressBrowserAudit = {
      organizationId: principal.organizationId,
      actorId: principal.userId,
      connectionId,
      operationId,
      operation,
      executionMode,
      policyDecision,
      result,
      timestamp: new Date().toISOString(),
      ...(extra.target ? { target: extra.target } : {}),
      ...(extra.currentState ? { currentState: extra.currentState } : {}),
      ...(extra.requestedState ? { requestedState: extra.requestedState } : {}),
      ...(extra.approvalId ? { approvalId: extra.approvalId } : {}),
      ...(extra.verificationState ? { verificationState: extra.verificationState } : {}),
      ...(extra.failureCode ? { failureCode: extra.failureCode } : {}),
    };
    this.auditEvents.push(event);
    await this.options.auditor?.record(event);
  }

  private async closeQuiet(principal: Principal, sessionId: string): Promise<void> {
    this.bindings.delete(sessionId);
    try {
      await this.options.browser.closeSession(principal, sessionId);
    } catch {
      // The operation result is already decided. Closing a crashed session must not hide it.
    }
  }
}

function rejectCaller(input: Record<string, unknown>): void {
  for (const key of CALLER_URL_FIELDS) {
    if (input[key] !== undefined) throw Errors.blocked("Arbitrary WordPress admin URLs and browser scripts are not accepted");
  }
  if (typeof input.action === "string") throw Errors.capabilityNotSupported(`WordPress action '${input.action}' is not available`);
}

function slugOf(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,80}$/u.test(value) || value === "all") {
    throw Errors.validation("WordPress target must be a single slug");
  }
  return value;
}

function stringField(value: unknown): string {
  if (typeof value !== "string") throw Errors.requiresInput("A connectionId is required");
  return value;
}

function firstPage(listed: Record<string, unknown>): string {
  const pages = listed.pages;
  if (!Array.isArray(pages) || pages.length === 0) throw Errors.browserUnavailable("Browser session has no page");
  const pageId = (pages[0] as { pageId?: string }).pageId;
  if (!pageId) throw Errors.browserUnavailable("Browser session has no page");
  return pageId;
}

function viewOf(raw: Record<string, unknown>): PageView {
  const elements = Array.isArray(raw.elements)
    ? raw.elements.map((item) => {
        const row = item as { role?: string; accessibleName?: string };
        return { ...(row.role ? { role: row.role } : {}), ...(row.accessibleName ? { accessibleName: row.accessibleName } : {}) };
      })
    : [];
  return {
    ...(typeof raw.url === "string" ? { url: sanitizeUrl(raw.url) } : {}),
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    text: typeof raw.text === "string" ? raw.text : "",
    elements,
  };
}

function adminUrl(site: URL, route: string): string {
  const base = site.pathname === "/" ? `${site.origin}/` : site.href.endsWith("/") ? site.href : `${site.href}/`;
  const target = new URL(route, base);
  if (target.origin !== site.origin) throw Errors.browserOriginBlocked("WordPress admin route left the site origin");
  return target.toString();
}

function operationState(error: AppError): string {
  if (error.code === "VERIFICATION_FAILED" || error.code === "BROWSER_VERIFICATION_FAILED") return "VERIFICATION_FAILED";
  if (error.code === "BROWSER_HUMAN_ACTION_REQUIRED") return "HUMAN_ACTION_REQUIRED";
  if (error.code === "APPROVAL_REQUIRED") return "APPROVAL_REQUIRED";
  if (error.code === "BLOCKED" || error.code === "CONFLICT" || error.code === "SCOPE_REQUIRED") return "BLOCKED";
  return "FAILED";
}
