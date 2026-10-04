import os from "node:os";
import { chromium, type Browser, type BrowserContext, type Download, type Frame, type Locator, type Page } from "playwright";
import { Errors, toAppError } from "@super-mcp/core";
import { prefixedId } from "@super-mcp/core";
import {
  BrowserCrashedError,
  type ActionEffect,
  type BrowserRuntime,
  type ContextOptions,
  type ElementRef,
  type ElementSnapshot,
  type NavigationResult,
  type RuntimeBrowser,
  type RuntimeContext,
  type RuntimePage,
  type WaitUntil,
} from "./runtime.js";

/** Server-owned Chromium launch arguments. Caller input cannot extend this list. */
export const APPROVED_CHROMIUM_ARGS = [
  "--disable-extensions",
  "--disable-default-apps",
  "--disable-sync",
  "--disable-translate",
  "--disable-component-update",
] as const;

export const PINNED_PLAYWRIGHT_VERSION = "1.63.0";

/**
 * Browser process environment. Application secrets are not forwarded.
 */
export function browserEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { LANG: source.LANG ?? "C" };
  if (source.PATH) env.PATH = source.PATH;
  const temp = os.tmpdir();
  env.HOME = temp;
  env.TMPDIR = temp;
  return env;
}

export function launchOptions(source: NodeJS.ProcessEnv = process.env): {
  headless: true;
  args: string[];
  env: Record<string, string>;
} {
  return { headless: true, args: [...APPROVED_CHROMIUM_ARGS], env: browserEnv(source) };
}

/**
 * One Chromium process, one ephemeral context per session.
 * No userDataDir, no storageState, no caller proxy, no caller flags.
 */
export class PlaywrightBrowserRuntime implements BrowserRuntime {
  private browser: PlaywrightBrowser | undefined;

  async launch(): Promise<RuntimeBrowser> {
    const browser = await chromium.launch(launchOptions());
    this.browser = new PlaywrightBrowser(browser);
    return this.browser;
  }
}

class PlaywrightBrowser implements RuntimeBrowser {
  crashed = false;
  open = true;
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly browser: Browser) {
    this.browser.on("disconnected", () => {
      this.crashed = true;
      this.open = false;
      for (const listener of this.listeners) listener();
    });
  }

  get version(): string {
    return this.browser.version();
  }

  async newContext(options: ContextOptions): Promise<RuntimeContext> {
    if (this.crashed || !this.open) throw new BrowserCrashedError();
    const context = await this.browser.newContext({
      acceptDownloads: options.acceptDownloads,
      permissions: [],
      bypassCSP: false,
      javaScriptEnabled: true,
      ignoreHTTPSErrors: false,
    });
    let blocked: unknown;
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (url === "about:blank") {
        await route.continue();
        return;
      }
      try {
        await options.guard(url);
        await route.continue();
      } catch (error) {
        blocked = error;
        await route.abort("blockedbyclient");
      }
    });
    return new PlaywrightSession(context, options, () => blocked, (error) => {
      blocked = error;
    });
  }

  async close(): Promise<void> {
    this.open = false;
    await this.browser.close();
  }

  onCrash(listener: () => void): void {
    this.listeners.push(listener);
  }

  crash(): void {
    void this.browser.close();
  }
}

class PlaywrightSession implements RuntimeContext {
  readonly id = prefixedId("bctx");
  closed = false;
  private readonly pageList: PlaywrightPage[] = [];
  private temps: string[] = [];

  constructor(
    private readonly context: BrowserContext,
    private readonly options: ContextOptions,
    private readonly readBlocked: () => unknown,
    private readonly setBlocked: (error: unknown) => void,
  ) {}

  async newPage(): Promise<RuntimePage> {
    if (this.closed) throw new BrowserCrashedError();
    const page = await this.context.newPage();
    const wrapped = new PlaywrightPage(page, this.options, this.readBlocked, this.setBlocked, this);
    this.pageList.push(wrapped);
    return wrapped;
  }

  pages(): readonly RuntimePage[] {
    return this.pageList.filter((page) => !page.discarded);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.temps = [];
    await this.context.close();
  }

  tempFiles(): readonly string[] {
    return this.temps;
  }

  dropTempSince(index: number): void {
    this.temps = this.temps.slice(0, index);
  }

  addTemp(name: string): void {
    this.temps.push(name);
  }
}

class PlaywrightPage implements RuntimePage {
  readonly id = prefixedId("bpage");
  discarded = false;
  private cachedText = "";
  private cachedTitle = "";
  private cachedStatus = 0;
  private previous: { url: string; title: string; text: string; status: number } | undefined;

  constructor(
    private readonly page: Page,
    private readonly options: ContextOptions,
    private readonly readBlocked: () => unknown,
    private readonly setBlocked: (error: unknown) => void,
    private readonly context: PlaywrightSession,
  ) {}

  url(): string {
    return this.page.url();
  }
  title(): string {
    return this.cachedTitle;
  }
  text(): string {
    return this.cachedText;
  }
  frames(): readonly string[] {
    return this.page.frames().map((frame) => frame.url());
  }
  status(): number {
    return this.cachedStatus;
  }
  summaries(): readonly ElementSnapshot[] {
    return [];
  }

  async goto(url: string, waitUntil: WaitUntil): Promise<NavigationResult> {
    this.previous = { url: this.page.url(), title: "", text: this.cachedText, status: this.cachedStatus };
    this.setBlocked(undefined);
    try {
      const response = await this.page.goto(url, { waitUntil, timeout: this.options.navigationTimeoutMs });
      const hops: string[] = [];
      let request = response?.request() ?? null;
      while (request) {
        hops.unshift(request.url());
        request = request.redirectedFrom();
      }
      if (hops.length === 0) hops.push(this.page.url());
      this.cachedStatus = response?.status() ?? 0;
      await this.refreshText();
      const blocked = this.readBlocked();
      if (blocked) throw blocked;
      return { hops, status: this.cachedStatus, loaded: this.cachedStatus >= 200 && this.cachedStatus < 400 };
    } catch (error) {
      const blocked = this.readBlocked();
      if (blocked) throw blocked;
      throw toAppError(error);
    }
  }

  async back(): Promise<NavigationResult> {
    this.setBlocked(undefined);
    const response = await this.page.goBack({ timeout: this.options.navigationTimeoutMs, waitUntil: "load" });
    this.cachedStatus = response?.status() ?? 200;
    await this.refreshText();
    const blocked = this.readBlocked();
    if (blocked) throw blocked;
    return { hops: [this.page.url()], status: this.cachedStatus, loaded: this.cachedStatus < 400 };
  }

  async forward(): Promise<NavigationResult> {
    this.setBlocked(undefined);
    const response = await this.page.goForward({ timeout: this.options.navigationTimeoutMs, waitUntil: "load" });
    this.cachedStatus = response?.status() ?? 200;
    await this.refreshText();
    const blocked = this.readBlocked();
    if (blocked) throw blocked;
    return { hops: [this.page.url()], status: this.cachedStatus, loaded: this.cachedStatus < 400 };
  }

  async reload(waitUntil: WaitUntil): Promise<NavigationResult> {
    return this.goto(this.page.url(), waitUntil);
  }

  async revert(): Promise<void> {
    if (!this.previous || this.previous.url === "about:blank") return;
    await this.goto(this.previous.url, "load");
  }

  async inspect(ref: ElementRef): Promise<ElementSnapshot | undefined> {
    const locator = this.locator(ref);
    if ((await locator.count()) !== 1) return undefined;
    const timeout = Math.min(this.options.actionTimeoutMs, 2_000);
    const form = locator.locator("xpath=ancestor-or-self::form");
    const [type, name, role, text, visible, enabled, editable, method, autocomplete, dataRisk] = await Promise.all([
      locator.getAttribute("type", { timeout }),
      locator.getAttribute("aria-label", { timeout }),
      locator.getAttribute("role", { timeout }),
      locator.innerText({ timeout }).catch(() => ""),
      locator.isVisible({ timeout }),
      locator.isEnabled({ timeout }),
      locator.isEditable({ timeout }).catch(() => false),
      form.count().then((count) => (count > 0 ? form.first().getAttribute("method", { timeout }) : null)).catch(() => null),
      locator.getAttribute("autocomplete", { timeout }),
      locator.getAttribute("data-risk", { timeout }),
    ]);
    const sensitive = type === "password" || type === "hidden" || autocomplete === "current-password" || autocomplete === "new-password";
    const challenge = autocomplete === "one-time-code"
      ? "mfa"
      : ref.frameUrl && /recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(ref.frameUrl)
        ? "captcha"
        : undefined;
    return {
      role: role ?? (type === "password" ? "textbox" : "generic"),
      accessibleName: name ?? "",
      tag: "element",
      ...(type ? { type } : {}),
      visible,
      enabled,
      editable,
      textPreview: sensitive ? "" : text.slice(0, 200),
      sensitive,
      ...(challenge ? { challenge } : {}),
      ...(method ? { formMethod: method } : {}),
      attributes: {
        ...(type ? { type } : {}),
        ...(dataRisk ? { "data-risk": dataRisk } : {}),
      },
    };
  }

  async click(ref: ElementRef): Promise<ActionEffect> {
    const locator = this.locator(ref);
    const beforeUrl = this.page.url();
    const beforeText = this.cachedText;
    let popupUrl: string | undefined;
    let download: Download | undefined;
    const onPopup = (popup: Page) => {
      popupUrl = popup.url();
      void popup.close();
    };
    const onDownload = (event: Download) => {
      download = event;
    };
    this.page.on("popup", onPopup);
    this.page.on("download", onDownload);
    try {
      await locator.click({ timeout: this.options.actionTimeoutMs });
      await this.refreshText();
    } finally {
      this.page.off("popup", onPopup);
      this.page.off("download", onDownload);
    }
    if (download) return { changed: true, download: await readDownload(download) };
    if (popupUrl) return { changed: true, popupUrl };
    if (this.page.url() !== beforeUrl) {
      return {
        changed: true,
        navigation: { hops: [this.page.url()], status: this.cachedStatus || 200, loaded: true },
      };
    }
    if (this.cachedText !== beforeText) return { changed: true, valueChanged: true };
    return { changed: false };
  }

  async fill(ref: ElementRef, value: string): Promise<ActionEffect> {
    const locator = this.locator(ref);
    await locator.fill(value, { timeout: this.options.actionTimeoutMs });
    return { changed: true, valueChanged: true };
  }

  async select(ref: ElementRef, value: string): Promise<ActionEffect> {
    await this.locator(ref).selectOption(value, { timeout: this.options.actionTimeoutMs });
    return { changed: true, valueChanged: true };
  }

  async setChecked(ref: ElementRef, checked: boolean): Promise<ActionEffect> {
    const locator = this.locator(ref);
    await (checked ? locator.check({ timeout: this.options.actionTimeoutMs }) : locator.uncheck({ timeout: this.options.actionTimeoutMs }));
    return { changed: true, valueChanged: true };
  }

  async press(key: string): Promise<ActionEffect> {
    await this.page.keyboard.press(key);
    return { changed: true, valueChanged: true };
  }

  async screenshot(fullPage: boolean): Promise<Buffer> {
    const bytes = await this.page.screenshot({ fullPage, type: "png", timeout: this.options.actionTimeoutMs });
    this.context.addTemp(`shot-${this.id}`);
    return bytes;
  }

  async wait(waitUntil: WaitUntil): Promise<void> {
    await this.page.waitForLoadState(waitUntil, { timeout: this.options.navigationTimeoutMs });
  }

  async attach(
    ref: ElementRef,
    file: { readonly filename: string; readonly mime: string; readonly bytes: Buffer },
  ): Promise<ActionEffect> {
    await this.locator(ref).setInputFiles({
      name: file.filename,
      mimeType: file.mime,
      buffer: file.bytes,
    });
    await this.refreshText();
    return { changed: true, valueChanged: true };
  }

  private locator(ref: ElementRef): Locator {
    const scope: Page | Frame = ref.frameUrl ? this.frame(ref.frameUrl) : this.page;
    if (ref.testId) return scope.getByTestId(ref.testId);
    if (ref.role && ref.name) return scope.getByRole(ref.role as "button", { name: ref.name });
    if (ref.label) return scope.getByLabel(ref.label);
    if (ref.text) return scope.getByText(ref.text);
    if (ref.css) return scope.locator(ref.css);
    if (ref.role) return scope.getByRole(ref.role as "button");
    throw Errors.browserActionBlocked("Element reference is incomplete");
  }

  private frame(url: string): Frame {
    const frame = this.page.frame({ url });
    if (!frame) throw Errors.browserActionBlocked("Frame is not available");
    return frame;
  }

  private async refreshText(): Promise<void> {
    this.cachedTitle = await this.page.title().catch(() => "");
    this.cachedText = await this.page.locator("body").innerText({ timeout: 1_000 }).catch(() => "");
  }
}

async function readDownload(download: Download): Promise<{ suggestedFilename: string; mime: string; bytes: Buffer; declaredSize: number; url?: string }> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  if (!stream) {
    await download.delete();
    throw Errors.browserDownloadBlocked("Download could not be read");
  }
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  const suggestedFilename = download.suggestedFilename();
  const url = download.url();
  await download.delete();
  return { suggestedFilename, mime: mimeFromName(suggestedFilename), bytes, declaredSize: bytes.length, url };
}

function mimeFromName(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();
  if (ext === "csv") return "text/csv";
  if (ext === "json") return "application/json";
  if (ext === "txt") return "text/plain";
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return "application/octet-stream";
}
