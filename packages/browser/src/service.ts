import type { Principal } from "@super-mcp/authorization";
import { Errors, prefixedId, toAppError, type AppError } from "@super-mcp/core";
import { ArtifactStore, type ArtifactKind } from "./artifacts.js";
import { assertBrowserDestination, assertSafeKey, assertSafeSelector, assertTransferAllowed, sanitizeFilename, sanitizeUrl } from "./guard.js";
import { resolveLimits, resolveProfile, type BrowserActionName, type BrowserLimits, type BrowserProfileInput, type ResolvedProfile } from "./policy.js";
import {
  BrowserCrashedError,
  targetOf,
  type ActionEffect,
  type BrowserRuntime,
  type ElementRef,
  type NavigationResult,
  type RuntimeBrowser,
  type RuntimeContext,
  type RuntimePage,
  type WaitUntil,
} from "./runtime.js";

export interface BrowserCredentialSource {
  reveal(organizationId: string, credentialId: string): Promise<string | undefined>;
}

export interface BrowserAuditEvent {
  readonly organizationId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly pageId?: string;
  readonly actionId: string;
  readonly actionType: string;
  readonly origin?: string;
  readonly url?: string;
  readonly policyDecision: "ALLOW" | "BLOCK";
  readonly approvalId?: string;
  readonly result: "SUCCESS" | "FAILURE";
  readonly failureCode?: string;
  readonly timestamp: string;
}

export interface BrowserAuditor {
  record(event: BrowserAuditEvent): Promise<void>;
}

/** Extension point for a future site catalog. Phase 16 does not ship one. */
export interface SitePolicy {
  classify(input: { readonly origin: string; readonly action: string; readonly target: string }): {
    readonly impact: "STANDARD" | "HIGH_IMPACT";
  };
}

export interface BrowserApproval {
  readonly sessionId: string;
  readonly pageId: string;
  readonly action: string;
  readonly origin: string;
  readonly risk: "HIGH";
  readonly target: string;
}

export interface BrowserServiceOptions {
  readonly runtime: BrowserRuntime;
  readonly credentials?: BrowserCredentialSource;
  readonly auditor?: BrowserAuditor;
  readonly sitePolicy?: SitePolicy;
  readonly now?: () => number;
  readonly resolver?: (hostname: string) => Promise<string[]>;
  readonly caps?: Partial<BrowserLimits>;
  readonly artifactTtlMs?: number;
}

interface Session {
  readonly id: string;
  readonly organizationId: string;
  readonly actorId: string;
  status: "ACTIVE" | "EXPIRED" | "CLOSED" | "FAILED";
  readonly profile: ResolvedProfile;
  readonly limits: BrowserLimits;
  context?: RuntimeContext;
  readonly browserVersion: string;
  readonly createdAt: number;
  expiresAt: number;
  lastActivityAt: number;
  closedAt?: number;
  actionCount: number;
  navigationCount: number;
  downloadCount: number;
  uploadCount: number;
  busy: boolean;
  auditApprovalId?: string;
}

const WAIT: readonly WaitUntil[] = ["load", "domcontentloaded", "networkidle"];

/**
 * Policy-controlled browser sessions. Each session owns one BrowserContext.
 * Callers send typed actions. They do not send Playwright code.
 */
export class BrowserService {
  private readonly profiles = new Map<string, ResolvedProfile>();
  private readonly sessions = new Map<string, Session>();
  private readonly artifacts = new ArtifactStore();
  private readonly now: () => number;
  private readonly caps: BrowserLimits;
  private readonly artifactTtlMs: number;
  private readonly sitePolicy: SitePolicy;
  private browser: RuntimeBrowser | undefined;
  private launching: Promise<RuntimeBrowser> | undefined;

  constructor(private readonly options: BrowserServiceOptions) {
    this.now = options.now ?? Date.now;
    this.caps = resolveLimits(options.caps);
    const ttl = options.artifactTtlMs ?? 15 * 60 * 1000;
    this.artifactTtlMs = Math.min(24 * 60 * 60 * 1000, Math.max(1_000, ttl));
    this.sitePolicy = options.sitePolicy ?? { classify: () => ({ impact: "STANDARD" }) };
  }

  registerProfile(input: BrowserProfileInput): void {
    const profile = resolveProfile(input);
    this.profiles.set(profile.id, profile);
  }

  profile(id: string): ResolvedProfile | undefined {
    return this.profiles.get(id);
  }

  exportCookies(): never {
    throw Errors.capabilityNotSupported("Cookie export is not available");
  }

  exportStorageState(): never {
    throw Errors.capabilityNotSupported("Browser storage export is not available");
  }

  async createSession(principal: Principal, profileId: string): Promise<Record<string, unknown>> {
    const profile = this.profiles.get(profileId);
    if (!profile) throw Errors.browserPolicyBlocked("Browser profile is not available");
    this.assertCapacity(principal, profile);
    const browser = await this.runtimeBrowser();
    const now = this.now();
    const session: Session = {
      id: prefixedId("bsess"),
      organizationId: principal.organizationId,
      actorId: principal.userId,
      status: "ACTIVE",
      profile,
      limits: profile.limits,
      browserVersion: browser.version,
      createdAt: now,
      expiresAt: now + profile.limits.maxSessionSeconds * 1000,
      lastActivityAt: now,
      actionCount: 0,
      navigationCount: 0,
      downloadCount: 0,
      uploadCount: 0,
      busy: false,
    };
    this.sessions.set(session.id, session);
    try {
      session.context = await browser.newContext({
        acceptDownloads: profile.allowDownloads,
        navigationTimeoutMs: profile.limits.navigationTimeoutMs,
        actionTimeoutMs: profile.limits.actionTimeoutMs,
        guard: async (url) => {
          await this.destination(session, url);
        },
      });
      await session.context.newPage();
    } catch (error) {
      this.sessions.delete(session.id);
      throw this.normalize(session, error);
    }
    await this.record(session, undefined, prefixedId("bact"), "create", "SUCCESS");
    return this.view(session);
  }

  async getSession(principal: Principal, sessionId: string): Promise<Record<string, unknown>> {
    const session = this.take(principal, sessionId);
    try {
      return this.view(session);
    } finally {
      session.busy = false;
    }
  }

  async closeSession(principal: Principal, sessionId: string): Promise<Record<string, unknown>> {
    const session = this.sessions.get(sessionId);
    if (!session || session.organizationId !== principal.organizationId) {
      throw Errors.notFound("Browser session not found");
    }
    if (session.status === "CLOSED") throw Errors.browserSessionClosed();
    if (session.status === "FAILED") throw Errors.browserUnavailable("Browser session failed", { status: "FAILED" });
    if (session.busy) throw Errors.conflict("Browser session already has an action in progress");
    session.busy = true;
    try {
      await session.context?.close();
      session.context = undefined;
      session.status = "CLOSED";
      session.closedAt = this.now();
      this.artifacts.deleteSession(session.id);
      await this.record(session, undefined, prefixedId("bact"), "close", "SUCCESS");
      return this.view(session);
    } finally {
      session.busy = false;
    }
  }

  async listPages(principal: Principal, sessionId: string): Promise<Record<string, unknown>> {
    return this.guarded(principal, sessionId, "observe", async (session) => ({
      pages: this.pages(session).map((page) => ({
        pageId: page.id,
        url: page.url() === "about:blank" ? undefined : sanitizeUrl(page.url()),
        title: page.title().slice(0, 200),
      })),
    }));
  }

  async getPage(principal: Principal, sessionId: string, pageId?: string): Promise<Record<string, unknown>> {
    return this.guarded(principal, sessionId, "observe", async (session, page) => this.observe(session, page), pageId);
  }

  async navigate(
    principal: Principal,
    input: { sessionId: string; pageId?: string; url: string; waitUntil?: WaitUntil },
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "navigate", async (session, page) => {
      this.bumpNavigation(session);
      const waitUntil = this.waitUntil(input.waitUntil);
      await this.destination(session, input.url);
      const result = await page.goto(input.url, waitUntil);
      await this.assertHops(session, page, result);
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async history(
    principal: Principal,
    input: { sessionId: string; pageId?: string; direction: "back" | "forward" | "reload"; waitUntil?: WaitUntil },
  ): Promise<Record<string, unknown>> {
    const action: BrowserActionName = input.direction === "back" ? "back" : input.direction === "forward" ? "forward" : "reload";
    return this.guarded(principal, input.sessionId, action, async (session, page) => {
      this.bumpNavigation(session);
      const result = input.direction === "back"
        ? await page.back()
        : input.direction === "forward"
          ? await page.forward()
          : await page.reload(this.waitUntil(input.waitUntil));
      await this.assertHops(session, page, result);
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async inspect(
    principal: Principal,
    input: { sessionId: string; pageId?: string; element: ElementRef },
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "inspect", async (session, page) => {
      assertSafeSelector(input.element.css);
      if (input.element.frameUrl) await this.destination(session, input.element.frameUrl);
      const snapshot = await page.inspect(input.element);
      if (!snapshot) throw Errors.browserActionBlocked("Element is not available");
      return {
        role: snapshot.role,
        accessibleName: snapshot.accessibleName,
        tag: snapshot.tag,
        visible: snapshot.visible,
        enabled: snapshot.enabled,
        editable: snapshot.editable,
        textPreview: snapshot.sensitive ? "" : snapshot.textPreview,
        sensitive: snapshot.sensitive,
        ...(snapshot.challenge ? { challenge: snapshot.challenge } : {}),
        attributes: snapshot.attributes,
      };
    }, input.pageId);
  }

  async click(
    principal: Principal,
    input: { sessionId: string; pageId?: string; element: ElementRef; approval?: BrowserApproval },
    approved: boolean,
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "click", async (session, page) => {
      assertSafeSelector(input.element.css);
      if (input.element.frameUrl) await this.destination(session, input.element.frameUrl);
      const snapshot = await page.inspect(input.element);
      if (!snapshot) throw Errors.browserActionBlocked("Element is not available");
      if (snapshot.challenge) throw Errors.browserHumanActionRequired();
      const origin = safeOrigin(page.url()) ?? "";
      const high = snapshot.attributes["data-risk"] === "high"
        || this.sitePolicy.classify({ origin, action: "click", target: targetOf(input.element) }).impact === "HIGH_IMPACT";
      const method = snapshot.formMethod?.toUpperCase();
      const submit = Boolean(method && method !== "GET");
      this.requireApproval(session, page, "click", targetOf(input.element), input.approval, approved, high || (submit && session.profile.requireApprovalFor.has("submit")));
      const effect = await page.click(input.element);
      if (effect.challenge) throw Errors.browserHumanActionRequired();
      if (effect.download) return this.acceptDownload(session, effect);
      if (effect.popupUrl) return this.acceptPopup(session, effect.popupUrl);
      if (effect.navigation) {
        await this.assertHops(session, page, effect.navigation);
        if (submit && page.text().toLowerCase().includes("validation error")) {
          throw Errors.browserVerificationFailed("Form submission reported a validation error");
        }
        return { verified: true, ...this.observe(session, page) };
      }
      if (!effect.changed && !effect.valueChanged) {
        throw Errors.browserVerificationFailed("Click did not change the page");
      }
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async fill(
    principal: Principal,
    input: { sessionId: string; pageId?: string; element: ElementRef; value?: string; credentialProfileId?: string; approval?: BrowserApproval },
    approved: boolean,
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "fill", async (session, page) => {
      assertSafeSelector(input.element.css);
      if (input.element.frameUrl) await this.destination(session, input.element.frameUrl);
      const snapshot = await page.inspect(input.element);
      if (!snapshot) throw Errors.browserActionBlocked("Element is not available");
      if (snapshot.challenge) throw Errors.browserHumanActionRequired();
      this.requireApproval(session, page, "fill", targetOf(input.element), input.approval, approved, session.profile.requireApprovalFor.has("fill"));
      const value = await this.fieldValue(principal, snapshot.sensitive, input.value, input.credentialProfileId);
      const effect = await page.fill(input.element, value);
      if (!effect.valueChanged) throw Errors.browserVerificationFailed("Fill did not change the field");
      return { verified: true, sensitive: snapshot.sensitive, ...(input.credentialProfileId ? { credentialProfileId: input.credentialProfileId } : {}) };
    }, input.pageId);
  }

  async choose(
    principal: Principal,
    input: { sessionId: string; pageId?: string; element: ElementRef; value?: string; checked?: boolean; kind: "select" | "check" | "uncheck"; approval?: BrowserApproval },
    approved: boolean,
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, input.kind, async (session, page) => {
      assertSafeSelector(input.element.css);
      const snapshot = await page.inspect(input.element);
      if (!snapshot) throw Errors.browserActionBlocked("Element is not available");
      if (snapshot.challenge) throw Errors.browserHumanActionRequired();
      this.requireApproval(session, page, input.kind, targetOf(input.element), input.approval, approved, session.profile.requireApprovalFor.has(input.kind));
      const effect = input.kind === "select"
        ? await page.select(input.element, this.plainValue(input.value))
        : await page.setChecked(input.element, input.kind === "check");
      if (!effect.valueChanged) throw Errors.browserVerificationFailed("The control did not change");
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async press(
    principal: Principal,
    input: { sessionId: string; pageId?: string; key: string },
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "press", async (session, page) => {
      void session;
      assertSafeKey(input.key);
      const effect = await page.press(input.key);
      if (!effect.changed) throw Errors.browserVerificationFailed("Key press was not observed");
      return { verified: true };
    }, input.pageId);
  }

  async screenshot(
    principal: Principal,
    input: { sessionId: string; pageId?: string; fullPage?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "screenshot", async (session, page) => {
      const context = this.context(session);
      const before = context.tempFiles().length;
      const bytes = await page.screenshot(input.fullPage === true);
      if (bytes.length > session.limits.maxScreenshotBytes || bytes.length > session.limits.maxArtifactBytes) {
        context.dropTempSince(before);
        throw Errors.browserResourceLimit("Screenshot exceeds the size limit");
      }
      const artifact = this.artifacts.put({
        organizationId: session.organizationId,
        sessionId: session.id,
        kind: "screenshot",
        mime: "image/png",
        filename: "screenshot.png",
        bytes,
        expiresAt: this.now() + this.artifactTtlMs,
      });
      return { artifactId: artifact.id, mime: artifact.mime, byteLength: bytes.length };
    }, input.pageId);
  }

  async wait(principal: Principal, input: { sessionId: string; pageId?: string; waitUntil?: WaitUntil }): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "wait", async (session, page) => {
      await page.wait(this.waitUntil(input.waitUntil));
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async verify(principal: Principal, input: { sessionId: string; pageId?: string }): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "verify", async (session, page) => {
      if (page.url() === "about:blank") throw Errors.browserVerificationFailed("No page has been verified");
      await this.destination(session, page.url());
      if (page.status() >= 400) throw Errors.browserVerificationFailed("Page is not in a successful state");
      return { verified: true, ...this.observe(session, page) };
    }, input.pageId);
  }

  async upload(
    principal: Principal,
    input: { sessionId: string; pageId?: string; element: ElementRef; artifactId: string; path?: string; filePath?: string; approval?: BrowserApproval },
    approved: boolean,
  ): Promise<Record<string, unknown>> {
    return this.guarded(principal, input.sessionId, "upload", async (session, page) => {
      if (input.path || input.filePath) throw Errors.browserUploadBlocked("Filesystem paths cannot be uploaded");
      if (!session.profile.allowUploads) throw Errors.browserUploadBlocked();
      const artifact = this.artifacts.get(principal.organizationId, input.artifactId, this.now());
      if (!artifact || artifact.kind !== "upload" || artifact.sessionId !== session.id) {
        throw Errors.notFound("Browser artifact not found");
      }
      assertTransferAllowed(artifact.filename, artifact.mime, artifact.bytes.length, session.limits.maxUploadBytes, "upload");
      this.requireApproval(session, page, "upload", input.artifactId, input.approval, approved, true);
      if (session.uploadCount >= 5) throw Errors.browserResourceLimit("Upload limit exceeded");
      const effect = await page.attach(input.element, { filename: artifact.filename, mime: artifact.mime, bytes: artifact.bytes });
      if (!effect.valueChanged) throw Errors.browserVerificationFailed("Upload was not observed on the page");
      session.uploadCount += 1;
      return { verified: true, artifactId: artifact.id, ...this.observe(session, page) };
    }, input.pageId);
  }

  async storeManagedFile(
    principal: Principal,
    sessionId: string,
    file: { filename: string; mime: string; bytes: Buffer; path?: string },
  ): Promise<string> {
    if (file.path || file.filename.startsWith("/") || file.filename.includes("..")) {
      throw Errors.browserUploadBlocked("Filesystem paths cannot be uploaded");
    }
    const session = this.sessions.get(sessionId);
    if (!session || session.organizationId !== principal.organizationId || session.status !== "ACTIVE") {
      throw Errors.notFound("Browser session not found");
    }
    const filename = sanitizeFilename(file.filename);
    assertTransferAllowed(filename, file.mime, file.bytes.length, session.limits.maxUploadBytes, "upload");
    return this.artifacts.put({
      organizationId: principal.organizationId,
      sessionId,
      kind: "upload",
      mime: file.mime,
      filename,
      bytes: file.bytes,
      expiresAt: this.now() + this.artifactTtlMs,
    }).id;
  }

  async readArtifact(
    principal: Principal,
    artifactId: string,
    kind?: ArtifactKind,
  ): Promise<Record<string, unknown>> {
    const artifact = this.artifacts.get(principal.organizationId, artifactId, this.now());
    if (!artifact || (kind && artifact.kind !== kind)) throw Errors.notFound("Browser artifact not found");
    const session = this.sessions.get(artifact.sessionId);
    if (!session || session.organizationId !== principal.organizationId) throw Errors.notFound("Browser artifact not found");
    await this.record(session, undefined, prefixedId("bact"), "artifact", "SUCCESS");
    return {
      artifactId: artifact.id,
      mime: artifact.mime,
      filename: artifact.filename,
      byteLength: artifact.bytes.length,
      bytesBase64: artifact.bytes.toString("base64"),
    };
  }

  async requestPermission(principal: Principal, sessionId: string, _name: string): Promise<never> {
    return this.guarded(principal, sessionId, "observe", async () => {
      throw Errors.browserPermissionBlocked("Browser permissions are denied");
    });
  }

  async shutdown(): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.status === "ACTIVE") {
        await session.context?.close();
        session.context = undefined;
        session.status = "CLOSED";
        this.artifacts.deleteSession(session.id);
      }
    }
    await this.browser?.close();
    this.browser = undefined;
  }

  private async guarded<T>(
    principal: Principal,
    sessionId: string,
    action: BrowserActionName,
    run: (session: Session, page: RuntimePage) => Promise<T>,
    pageId?: string,
  ): Promise<T> {
    const session = this.take(principal, sessionId);
    const actionId = prefixedId("bact");
    let page: RuntimePage | undefined;
    try {
      this.consume(session, action);
      page = this.page(session, pageId);
      const output = await this.bound(run(session, page), session.limits.actionTimeoutMs);
      await this.record(session, page, actionId, action, "SUCCESS");
      return output;
    } catch (error) {
      const failure = this.normalize(session, error);
      await this.record(session, page, actionId, action, "FAILURE", failure.code);
      throw failure;
    } finally {
      session.busy = false;
    }
  }

  private take(principal: Principal, sessionId: string): Session {
    const session = this.sessions.get(sessionId);
    if (!session || session.organizationId !== principal.organizationId) {
      throw Errors.notFound("Browser session not found");
    }
    if (session.status === "CLOSED") throw Errors.browserSessionClosed();
    if (session.status === "FAILED") throw Errors.browserUnavailable("Browser session failed", { status: "FAILED" });
    if (session.status === "EXPIRED") throw Errors.browserSessionExpired();
    const now = this.now();
    if (now >= session.expiresAt || now - session.lastActivityAt >= session.limits.maxIdleSeconds * 1000) {
      session.status = "EXPIRED";
      void session.context?.close();
      session.context = undefined;
      this.artifacts.deleteSession(session.id);
      throw Errors.browserSessionExpired();
    }
    if (session.busy) throw Errors.conflict("Browser session already has an action in progress");
    session.busy = true;
    session.lastActivityAt = now;
    return session;
  }

  private consume(session: Session, action: BrowserActionName): void {
    if (!session.profile.allowedActions.has(action)) {
      throw Errors.browserActionBlocked("Action is not allowed by policy");
    }
    session.actionCount += 1;
    if (session.actionCount > session.limits.maxActions) {
      throw Errors.browserResourceLimit("Browser session action budget is exhausted");
    }
  }

  private bumpNavigation(session: Session): void {
    session.navigationCount += 1;
    if (session.navigationCount > session.limits.maxNavigationDepth) {
      throw Errors.browserResourceLimit("Navigation budget is exhausted");
    }
  }

  private async destination(session: Session, url: string) {
    return assertBrowserDestination(url, session.profile, this.options.resolver ? { resolver: this.options.resolver } : {});
  }

  private async assertHops(session: Session, page: RuntimePage, result: NavigationResult): Promise<void> {
    if (result.hops.length - 1 > session.limits.maxRedirects) {
      await page.revert();
      throw Errors.browserResourceLimit("Redirect limit exceeded");
    }
    try {
      for (const hop of result.hops) await this.destination(session, hop);
    } catch (error) {
      await page.revert();
      throw error;
    }
    if (!result.loaded || result.status >= 400) {
      throw Errors.browserVerificationFailed("Navigation did not reach an allowed page");
    }
  }

  private async acceptDownload(session: Session, effect: ActionEffect): Promise<Record<string, unknown>> {
    const payload = effect.download;
    if (!payload) throw Errors.browserDownloadBlocked();
    if (!session.profile.allowDownloads) throw Errors.browserDownloadBlocked();
    if (session.downloadCount >= session.limits.maxDownloads) throw Errors.browserResourceLimit("Download limit exceeded");
    if (payload.url) await this.destination(session, payload.url);
    const filename = sanitizeFilename(payload.suggestedFilename);
    const size = Math.max(payload.declaredSize, payload.bytes.length);
    assertTransferAllowed(filename, payload.mime, size, session.limits.maxArtifactBytes, "download");
    if (payload.bytes.length > session.limits.maxArtifactBytes) throw Errors.browserResourceLimit("Download exceeds the size limit");
    const artifact = this.artifacts.put({
      organizationId: session.organizationId,
      sessionId: session.id,
      kind: "download",
      mime: payload.mime,
      filename,
      bytes: payload.bytes,
      expiresAt: this.now() + this.artifactTtlMs,
    });
    session.downloadCount += 1;
    return { verified: true, artifactId: artifact.id, filename, mime: payload.mime, byteLength: payload.bytes.length };
  }

  private async acceptPopup(session: Session, popupUrl: string): Promise<Record<string, unknown>> {
    await this.destination(session, popupUrl);
    if (!session.profile.allowPopups) throw Errors.browserActionBlocked("Popups are disabled");
    const context = this.context(session);
    if (context.pages().length >= session.limits.maxPages) {
      throw Errors.browserResourceLimit("Page limit exceeded");
    }
    const popup = await context.newPage();
    const result = await popup.goto(popupUrl, "load");
    await this.assertHops(session, popup, result);
    return { verified: true, pageId: popup.id, ...this.observe(session, popup) };
  }

  private requireApproval(
    session: Session,
    page: RuntimePage,
    action: string,
    target: string,
    approval: BrowserApproval | undefined,
    approved: boolean,
    required: boolean,
  ): void {
    if (!required) return;
    session.auditApprovalId = approval?.target;
    if (!approved || !approval) throw Errors.approvalRequired("Browser action requires approval");
    const origin = safeOrigin(page.url()) ?? "";
    if (
      approval.sessionId !== session.id
      || approval.pageId !== page.id
      || approval.action !== action
      || approval.origin !== origin
      || approval.risk !== "HIGH"
      || approval.target !== target
    ) {
      throw Errors.conflict("Browser approval does not match this action");
    }
  }

  private async fieldValue(
    principal: Principal,
    sensitive: boolean,
    value: string | undefined,
    credentialProfileId: string | undefined,
  ): Promise<string> {
    if (sensitive) {
      if (value) throw Errors.browserActionBlocked("Sensitive fields require a credential reference");
      if (!credentialProfileId || !this.options.credentials) {
        throw Errors.browserActionBlocked("Sensitive fields require a credential reference");
      }
      const secret = await this.options.credentials.reveal(principal.organizationId, credentialProfileId);
      if (!secret) throw Errors.notFound("Credential not found");
      return secret;
    }
    return this.plainValue(value);
  }

  private plainValue(value: string | undefined): string {
    if (!value || value.length > 2_000 || /javascript:/i.test(value)) {
      throw Errors.browserActionBlocked("Field value is not allowed");
    }
    return value;
  }

  private observe(session: Session, page: RuntimePage): Record<string, unknown> {
    return {
      url: page.url() === "about:blank" ? undefined : sanitizeUrl(page.url()),
      title: page.title().slice(0, 200),
      text: page.text().slice(0, session.limits.maxTextChars),
      origin: safeOrigin(page.url()),
      status: page.status(),
      elements: page.summaries().slice(0, session.limits.maxElements).map((item) => ({
        role: item.role,
        accessibleName: item.accessibleName,
        tag: item.tag,
        visible: item.visible,
        enabled: item.enabled,
        sensitive: item.sensitive,
      })),
    };
  }

  private view(session: Session): Record<string, unknown> {
    const page = session.context?.pages()[0];
    return {
      sessionId: session.id,
      status: session.status,
      expiresAt: new Date(session.expiresAt).toISOString(),
      browser: "chromium",
      browserVersion: session.browserVersion,
      allowedOriginSummary: session.profile.originSummary,
      capabilities: [...session.profile.allowedActions].sort(),
      pageCount: session.context?.pages().length ?? 0,
      actionCount: session.actionCount,
      downloadCount: session.downloadCount,
      uploadCount: session.uploadCount,
      ...(page && page.url() !== "about:blank" ? { currentUrl: sanitizeUrl(page.url()), currentOrigin: safeOrigin(page.url()) } : {}),
    };
  }

  private page(session: Session, pageId?: string): RuntimePage {
    const found = pageId ? this.pages(session).find((item) => item.id === pageId) : this.pages(session)[0];
    if (!found) throw Errors.notFound("Browser page not found");
    return found;
  }

  private pages(session: Session): readonly RuntimePage[] {
    return this.context(session).pages();
  }

  private context(session: Session): RuntimeContext {
    if (!session.context) throw Errors.browserUnavailable("Browser session failed", { status: session.status });
    return session.context;
  }

  private assertCapacity(principal: Principal, profile: ResolvedProfile): void {
    const active = [...this.sessions.values()].filter((session) => session.status === "ACTIVE");
    const tenantCap = Math.min(profile.limits.maxSessionsPerTenant, this.caps.maxSessionsPerTenant);
    const actorCap = Math.min(profile.limits.maxSessionsPerActor, this.caps.maxSessionsPerActor);
    const globalCap = Math.min(profile.limits.maxSessionsGlobal, this.caps.maxSessionsGlobal);
    if (active.length >= globalCap) throw Errors.browserResourceLimit("Browser session limit exceeded");
    const mine = active.filter((session) => session.organizationId === principal.organizationId);
    if (mine.length >= tenantCap) throw Errors.browserResourceLimit("Browser session limit exceeded");
    if (mine.filter((session) => session.actorId === principal.userId).length >= actorCap) {
      throw Errors.browserResourceLimit("Browser session limit exceeded");
    }
  }

  private async runtimeBrowser(): Promise<RuntimeBrowser> {
    if (this.browser && this.browser.open && !this.browser.crashed) return this.browser;
    if (!this.launching) {
      this.launching = this.options.runtime.launch()
        .then((browser) => {
          browser.onCrash(() => this.failAll());
          this.browser = browser;
          return browser;
        })
        .finally(() => {
          this.launching = undefined;
        });
    }
    try {
      return await this.launching;
    } catch {
      throw Errors.browserUnavailable("Browser runtime did not start");
    }
  }

  private failAll(): void {
    for (const session of this.sessions.values()) this.failSession(session);
    this.browser = undefined;
  }

  private failSession(session: Session): void {
    if (session.status === "CLOSED" || session.status === "FAILED") return;
    session.status = "FAILED";
    session.busy = false;
    const context = session.context;
    session.context = undefined;
    this.artifacts.deleteSession(session.id);
    void context?.close();
  }

  private normalize(session: Session, error: unknown): AppError {
    if (error instanceof BrowserCrashedError) {
      this.failSession(session);
      return Errors.browserUnavailable("Browser session failed", { status: "FAILED" });
    }
    return toAppError(error);
  }

  private waitUntil(value: WaitUntil | undefined): WaitUntil {
    const wait = value ?? "load";
    if (!WAIT.includes(wait)) throw Errors.browserActionBlocked("Wait condition is not allowed");
    return wait;
  }

  private bound<T>(work: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Errors.browserActionTimeout()), ms);
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async record(
    session: Session,
    page: RuntimePage | undefined,
    actionId: string,
    action: string,
    result: "SUCCESS" | "FAILURE",
    failureCode?: string,
  ): Promise<void> {
    if (!this.options.auditor) return;
    const url = page && page.url() !== "about:blank" ? sanitizeUrl(page.url()) : undefined;
    await this.options.auditor.record({
      organizationId: session.organizationId,
      actorId: session.actorId,
      sessionId: session.id,
      ...(page ? { pageId: page.id } : {}),
      actionId,
      actionType: action,
      ...(url ? { origin: safeOrigin(url), url } : {}),
      policyDecision: result === "SUCCESS" ? "ALLOW" : "BLOCK",
      ...(session.auditApprovalId ? { approvalId: session.auditApprovalId } : {}),
      result,
      ...(failureCode ? { failureCode } : {}),
      timestamp: new Date(this.now()).toISOString(),
    });
  }
}

function safeOrigin(input: string): string | undefined {
  try {
    return new URL(input).origin;
  } catch {
    return undefined;
  }
}
