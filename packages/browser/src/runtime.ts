export type WaitUntil = "load" | "domcontentloaded" | "networkidle";

export interface ElementRef {
  readonly role?: string;
  readonly name?: string;
  readonly label?: string;
  readonly text?: string;
  readonly testId?: string;
  readonly css?: string;
  readonly frameUrl?: string;
}

export interface ElementSnapshot {
  readonly role: string;
  readonly accessibleName: string;
  readonly tag: string;
  readonly type?: string;
  readonly visible: boolean;
  readonly enabled: boolean;
  readonly editable: boolean;
  readonly textPreview: string;
  readonly sensitive: boolean;
  readonly challenge?: "captcha" | "mfa";
  readonly formMethod?: string;
  readonly attributes: Readonly<Record<string, string>>;
  /** Runtime-only filled value. Never copy this into tool output or audit. */
  readonly filled?: string;
}

export interface NavigationResult {
  readonly hops: readonly string[];
  readonly status: number;
  readonly loaded: boolean;
}

export interface DownloadPayload {
  readonly suggestedFilename: string;
  readonly mime: string;
  readonly bytes: Buffer;
  readonly declaredSize: number;
  readonly url?: string;
}

export interface ActionEffect {
  readonly changed: boolean;
  readonly navigation?: NavigationResult;
  readonly popupUrl?: string;
  readonly download?: DownloadPayload;
  readonly formMethod?: string;
  readonly challenge?: "captcha" | "mfa";
  readonly valueChanged?: boolean;
}

export interface RuntimePage {
  readonly id: string;
  url(): string;
  title(): string;
  text(): string;
  frames(): readonly string[];
  status(): number;
  summaries(): readonly ElementSnapshot[];
  goto(url: string, waitUntil: WaitUntil): Promise<NavigationResult>;
  back(): Promise<NavigationResult>;
  forward(): Promise<NavigationResult>;
  reload(waitUntil: WaitUntil): Promise<NavigationResult>;
  revert(): Promise<void>;
  inspect(ref: ElementRef): Promise<ElementSnapshot | undefined>;
  click(ref: ElementRef): Promise<ActionEffect>;
  fill(ref: ElementRef, value: string): Promise<ActionEffect>;
  select(ref: ElementRef, value: string): Promise<ActionEffect>;
  setChecked(ref: ElementRef, checked: boolean): Promise<ActionEffect>;
  press(key: string): Promise<ActionEffect>;
  screenshot(fullPage: boolean): Promise<Buffer>;
  wait(waitUntil: WaitUntil): Promise<void>;
  attach(ref: ElementRef, file: { readonly filename: string; readonly mime: string; readonly bytes: Buffer }): Promise<ActionEffect>;
}

export interface ContextOptions {
  readonly acceptDownloads: boolean;
  readonly guard: (url: string) => Promise<void>;
  readonly navigationTimeoutMs: number;
  readonly actionTimeoutMs: number;
}

export interface RuntimeContext {
  readonly id: string;
  newPage(): Promise<RuntimePage>;
  pages(): readonly RuntimePage[];
  close(): Promise<void>;
  readonly closed: boolean;
  tempFiles(): readonly string[];
  dropTempSince(index: number): void;
}

export interface RuntimeBrowser {
  readonly version: string;
  newContext(options: ContextOptions): Promise<RuntimeContext>;
  close(): Promise<void>;
  onCrash(listener: () => void): void;
  crash(): void;
  readonly crashed: boolean;
  readonly open: boolean;
}

export interface BrowserRuntime {
  launch(): Promise<RuntimeBrowser>;
}

export class BrowserCrashedError extends Error {
  constructor() {
    super("Browser crashed");
    this.name = "BrowserCrashedError";
  }
}

export function targetOf(ref: ElementRef): string {
  return ref.testId ?? ref.label ?? ref.name ?? ref.role ?? ref.text ?? ref.css ?? "";
}
