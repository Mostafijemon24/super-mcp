import { prefixedId } from "@super-mcp/core";
import {
  BrowserCrashedError,
  type ActionEffect,
  type BrowserRuntime,
  type ContextOptions,
  type DownloadPayload,
  type ElementRef,
  type ElementSnapshot,
  type NavigationResult,
  type RuntimeBrowser,
  type RuntimeContext,
  type RuntimePage,
  type WaitUntil,
} from "./runtime.js";

export interface FakeElement {
  readonly testId?: string;
  readonly role: string;
  readonly name: string;
  readonly tag: string;
  readonly type?: string;
  readonly text?: string;
  readonly css?: string;
  readonly frameUrl?: string;
  readonly visible?: boolean;
  readonly enabled?: boolean;
  readonly editable?: boolean;
  readonly sensitive?: boolean;
  readonly challenge?: "captcha" | "mfa";
  readonly attributes?: Readonly<Record<string, string>>;
  readonly click?: {
    readonly navigate?: string;
    readonly popup?: string;
    readonly formMethod?: string;
    readonly download?: DownloadPayload;
    /** Replace the current document text. Tests use this to show the page after an admin action. */
    readonly text?: string;
  };
  filled?: string;
  selected?: string;
  checked?: boolean;
}

export interface FakeDocument {
  readonly title: string;
  text: string;
  readonly status?: number;
  readonly frames?: readonly string[];
  readonly elements?: readonly FakeElement[];
  readonly screenshotSize?: number;
}

export interface FakeWorld {
  readonly redirects: Map<string, readonly string[]>;
  readonly pages: Map<string, FakeDocument>;
}

export class FakeBrowserRuntime implements BrowserRuntime {
  readonly contexts: FakeContext[] = [];
  launchCount = 0;
  processCount = 0;
  hold: Promise<void> | undefined;
  holdNext = false;
  delayMs = 0;
  private enteredResolve: (() => void) | undefined;
  readonly entered: Promise<void> = new Promise((resolve) => {
    this.enteredResolve = resolve;
  });
  private browser: FakeBrowser | undefined;

  constructor(readonly world: FakeWorld) {}

  crash(): void {
    this.browser?.crash();
  }

  async launch(): Promise<RuntimeBrowser> {
    this.launchCount += 1;
    this.processCount += 1;
    this.browser = new FakeBrowser(this);
    return this.browser;
  }

  async gate(): Promise<void> {
    if (!this.holdNext) return;
    this.holdNext = false;
    this.enteredResolve?.();
    if (this.hold) await this.hold;
  }

  peekFilled(testId: string): string | undefined {
    for (const context of this.contexts) {
      for (const page of context.pageList) {
        const found = page.elements.find((element) => element.testId === testId && element.filled !== undefined);
        if (found?.filled !== undefined) return found.filled;
      }
    }
    return undefined;
  }
}

class FakeBrowser implements RuntimeBrowser {
  readonly version = "Chromium fake";
  crashed = false;
  open = true;
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly runtime: FakeBrowserRuntime) {}

  async newContext(options: ContextOptions): Promise<RuntimeContext> {
    this.assertOpen();
    const context = new FakeContext(this.runtime, this, options);
    this.runtime.contexts.push(context);
    return context;
  }

  async close(): Promise<void> {
    this.open = false;
    this.runtime.processCount = Math.max(0, this.runtime.processCount - 1);
    for (const context of this.runtime.contexts) {
      if (!context.closed) await context.close();
    }
  }

  onCrash(listener: () => void): void {
    this.listeners.push(listener);
  }

  crash(): void {
    this.crashed = true;
    this.open = false;
    this.runtime.processCount = 0;
    for (const listener of this.listeners) listener();
  }

  private assertOpen(): void {
    if (this.crashed || !this.open) throw new BrowserCrashedError();
  }
}

class FakeContext implements RuntimeContext {
  readonly id = prefixedId("bctx");
  readonly pageList: FakePage[] = [];
  closed = false;
  readonly cookieJar = new Map<string, string>();
  private temps: string[] = [];
  readonly acceptDownloads: boolean;
  readonly guard: (url: string) => Promise<void>;

  constructor(
    readonly runtime: FakeBrowserRuntime,
    readonly browser: FakeBrowser,
    options: ContextOptions,
  ) {
    this.acceptDownloads = options.acceptDownloads;
    this.guard = options.guard;
  }

  async newPage(): Promise<RuntimePage> {
    if (this.closed || this.browser.crashed) throw new BrowserCrashedError();
    const page = new FakePage(this);
    this.pageList.push(page);
    return page;
  }

  pages(): readonly RuntimePage[] {
    return this.pageList.filter((page) => !page.discarded);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.temps = [];
    this.cookieJar.clear();
    for (const page of this.pageList) page.discarded = true;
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

class FakePage implements RuntimePage {
  readonly id = prefixedId("bpage");
  discarded = false;
  elements: FakeElement[] = [];
  private currentUrl = "about:blank";
  private currentTitle = "";
  private currentText = "";
  private currentStatus = 0;
  private currentFrames: string[] = [];
  private history: string[] = [];
  private index = -1;
  private snapshot: { url: string; title: string; text: string; status: number; frames: string[] } | undefined;

  constructor(private readonly context: FakeContext) {}

  url(): string {
    return this.currentUrl;
  }
  title(): string {
    return this.currentTitle;
  }
  text(): string {
    return this.currentText;
  }
  frames(): readonly string[] {
    return this.currentFrames;
  }
  status(): number {
    return this.currentStatus;
  }
  summaries(): readonly ElementSnapshot[] {
    return this.elements
      .filter((element) => !element.frameUrl)
      .map((element) => ({
        role: element.role,
        accessibleName: element.name,
        tag: element.tag,
        ...(element.type ? { type: element.type } : {}),
        visible: element.visible !== false,
        enabled: element.enabled !== false,
        editable: element.editable === true || element.tag === "input" || element.tag === "textarea",
        textPreview: (element.text ?? element.name).slice(0, 200),
        sensitive: element.sensitive === true || element.type === "password",
        ...(element.challenge ? { challenge: element.challenge } : {}),
        attributes: {},
      }));
  }

  async goto(url: string, _waitUntil: WaitUntil): Promise<NavigationResult> {
    await this.begin();
    this.snapshot = this.capture();
    const hops = [...(this.context.runtime.world.redirects.get(url) ?? [url])];
    for (const hop of hops) await this.context.guard(hop);
    this.commit(hops[hops.length - 1] ?? url, hops);
    return this.result(hops);
  }

  async back(): Promise<NavigationResult> {
    await this.begin();
    this.snapshot = this.capture();
    if (this.index <= 0) return { hops: [this.currentUrl], status: this.currentStatus, loaded: true };
    this.index -= 1;
    const url = this.history[this.index]!;
    await this.context.guard(url);
    this.commit(url, [url]);
    return this.result([url]);
  }

  async forward(): Promise<NavigationResult> {
    await this.begin();
    this.snapshot = this.capture();
    if (this.index >= this.history.length - 1) return { hops: [this.currentUrl], status: this.currentStatus, loaded: true };
    this.index += 1;
    const url = this.history[this.index]!;
    await this.context.guard(url);
    this.commit(url, [url]);
    return this.result([url]);
  }

  async reload(waitUntil: WaitUntil): Promise<NavigationResult> {
    return this.goto(this.currentUrl, waitUntil);
  }

  async revert(): Promise<void> {
    if (!this.snapshot) return;
    this.currentUrl = this.snapshot.url;
    this.currentTitle = this.snapshot.title;
    this.currentText = this.snapshot.text;
    this.currentStatus = this.snapshot.status;
    this.currentFrames = this.snapshot.frames;
    this.elements = this.context.runtime.world.pages.get(this.currentUrl)?.elements?.map((element) => ({ ...element })) ?? [];
  }

  async inspect(ref: ElementRef): Promise<ElementSnapshot | undefined> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return undefined;
    const attributes: Record<string, string> = {};
    for (const [key, value] of Object.entries(element.attributes ?? {})) {
      if (key === "id" || key === "name" || key === "type" || key === "role" || key === "data-risk") attributes[key] = value;
    }
    return {
      role: element.role,
      accessibleName: element.name,
      tag: element.tag,
      ...(element.type ? { type: element.type } : {}),
      visible: element.visible !== false,
      enabled: element.enabled !== false,
      editable: element.editable === true || element.tag === "input" || element.tag === "textarea",
      textPreview: (element.text ?? element.name).slice(0, 200),
      sensitive: element.sensitive === true || element.type === "password",
      ...(element.challenge ? { challenge: element.challenge } : {}),
      ...(element.click?.formMethod ? { formMethod: element.click.formMethod } : {}),
      attributes,
    };
  }

  async click(ref: ElementRef): Promise<ActionEffect> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return { changed: false };
    if (element.challenge) return { changed: false, challenge: element.challenge };
    const click = element.click;
    if (!click) return { changed: false };
    if (click.text !== undefined) {
      this.currentText = click.text;
      const doc = this.context.runtime.world.pages.get(this.currentUrl);
      if (doc) doc.text = click.text;
      return { changed: true, valueChanged: true };
    }
    if (click.download) {
      if (!this.context.acceptDownloads) return { changed: true, download: click.download, formMethod: click.formMethod };
      return { changed: true, download: click.download, formMethod: click.formMethod };
    }
    if (click.popup) return { changed: true, popupUrl: click.popup, formMethod: click.formMethod };
    if (click.navigate) {
      const navigation = await this.goto(click.navigate, "load");
      return { changed: true, navigation, ...(click.formMethod ? { formMethod: click.formMethod } : {}) };
    }
    return { changed: false, ...(click.formMethod ? { formMethod: click.formMethod } : {}) };
  }

  async fill(ref: ElementRef, value: string): Promise<ActionEffect> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return { changed: false };
    if (element.challenge === "mfa" || element.challenge === "captcha") return { changed: false, challenge: element.challenge };
    element.filled = value;
    return { changed: true, valueChanged: true };
  }

  async select(ref: ElementRef, value: string): Promise<ActionEffect> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return { changed: false };
    element.selected = value;
    return { changed: true, valueChanged: true };
  }

  async setChecked(ref: ElementRef, checked: boolean): Promise<ActionEffect> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return { changed: false };
    element.checked = checked;
    return { changed: true, valueChanged: true };
  }

  async press(_key: string): Promise<ActionEffect> {
    await this.begin();
    return { changed: true, valueChanged: true };
  }

  async screenshot(fullPage: boolean): Promise<Buffer> {
    await this.begin();
    const doc = this.context.runtime.world.pages.get(this.currentUrl);
    const size = doc?.screenshotSize ?? (fullPage ? 64 : 32);
    this.context.addTemp(`shot-${this.id}`);
    const bytes = Buffer.alloc(Math.max(size, 17));
    Buffer.from("PNG-SECRET-MARKER").copy(bytes);
    return bytes;
  }

  async wait(_waitUntil: WaitUntil): Promise<void> {
    await this.begin();
  }

  async attach(ref: ElementRef, file: { readonly filename: string; readonly mime: string; readonly bytes: Buffer }): Promise<ActionEffect> {
    await this.begin();
    const element = this.find(ref);
    if (!element) return { changed: false };
    element.filled = file.filename;
    this.currentText = `${this.currentText}\nuploaded:${file.filename}`;
    return { changed: true, valueChanged: true };
  }

  private async begin(): Promise<void> {
    if (this.discarded || this.context.closed || this.context.browser.crashed) throw new BrowserCrashedError();
    await this.context.runtime.gate();
    if (this.context.runtime.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.context.runtime.delayMs));
    }
  }

  private find(ref: ElementRef): FakeElement | undefined {
    return this.elements.find((element) => {
      if (ref.frameUrl && element.frameUrl !== ref.frameUrl) return false;
      if (!ref.frameUrl && element.frameUrl) return false;
      if (ref.testId) return element.testId === ref.testId;
      if (ref.css) return element.css === ref.css;
      if (ref.role && ref.name) return element.role === ref.role && element.name === ref.name;
      if (ref.label) return element.name === ref.label;
      if (ref.text) return (element.text ?? element.name) === ref.text;
      if (ref.role) return element.role === ref.role;
      return false;
    });
  }

  private commit(url: string, _hops: readonly string[]): void {
    const doc = this.context.runtime.world.pages.get(url);
    this.currentUrl = url;
    this.currentTitle = doc?.title ?? "";
    this.currentText = doc?.text ?? "";
    this.currentStatus = doc?.status ?? (doc ? 200 : 404);
    this.currentFrames = [...(doc?.frames ?? [])];
    this.elements = (doc?.elements ?? []).map((element) => ({ ...element }));
    try {
      this.context.cookieJar.set(new URL(url).hostname, this.context.id);
    } catch {
      // about:blank has no host cookie
    }
    if (this.history[this.index] !== url) {
      this.history = this.history.slice(0, this.index + 1);
      this.history.push(url);
      this.index = this.history.length - 1;
    }
  }

  private result(hops: readonly string[]): NavigationResult {
    return { hops, status: this.currentStatus, loaded: this.currentStatus > 0 && this.currentStatus < 400 };
  }

  private capture() {
    return {
      url: this.currentUrl,
      title: this.currentTitle,
      text: this.currentText,
      status: this.currentStatus,
      frames: [...this.currentFrames],
    };
  }
}
