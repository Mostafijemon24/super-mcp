import { AppError, Errors } from "@super-mcp/core";
import { assertSafeUrl } from "@super-mcp/security";
import { isSameSite, resolveHref } from "./url.js";

/**
 * SSRF-safe, domain-bound HTTP fetcher (§15, §40, §41).
 *
 * There is deliberately NO generic `seo.fetch(url)` tool. Every outbound request
 * goes through this fetcher, which:
 *  - validates scheme + resolves DNS and blocks private/loopback/link-local/
 *    cloud-metadata destinations (via `assertSafeUrl`),
 *  - optionally binds the target to the selected website's domain,
 *  - follows redirects MANUALLY, re-validating SSRF + domain binding on EVERY hop
 *    (so a public URL cannot 302 into a private network),
 *  - enforces a byte cap, a redirect cap, a timeout, and (optionally) content-type.
 */

export interface FetchHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly signal?: AbortSignal;
}

export interface FetchHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Injectable transport (real fetch in prod; fixtures/fakes in tests). */
export interface HttpTransport {
  send(req: FetchHttpRequest): Promise<FetchHttpResponse>;
}

export interface SafeFetchOptions {
  readonly method?: "GET" | "HEAD";
  /** Restrict the target (and every redirect hop) to this website's domain. */
  readonly bindToSite?: URL;
  /** Allow plain http (dev/integration/tests only). */
  readonly allowHttp?: boolean;
  /** Injectable DNS resolver (tests). */
  readonly resolver?: (hostname: string) => Promise<string[]>;
  /** Exact hostnames that bypass DNS checks (tests only). */
  readonly allowHosts?: readonly string[];
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  /** When set, the response content-type must start with one of these. */
  readonly expectContentTypes?: readonly string[];
}

export interface SafeFetchResult {
  readonly finalUrl: string;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly redirects: number;
  readonly bytes: number;
}

const DEFAULTS = {
  maxBytes: 3_000_000,
  maxRedirects: 5,
  timeoutMs: 15_000,
};

/** Default transport: global fetch with MANUAL redirects and a byte cap. */
export function createFetchTransport(maxBytes: number): HttpTransport {
  return {
    async send(req: FetchHttpRequest): Promise<FetchHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        redirect: "manual",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw Errors.remoteError(`Response exceeded ${maxBytes} bytes`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

export class SafeFetcher {
  private readonly transport: HttpTransport;

  constructor(options: { transport?: HttpTransport; maxBytes?: number } = {}) {
    this.transport = options.transport ?? createFetchTransport(options.maxBytes ?? DEFAULTS.maxBytes);
  }

  async fetch(input: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
    const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
    const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    const method = options.method ?? "GET";

    let current = input;
    let redirects = 0;

    for (;;) {
      // 1. SSRF validation (scheme + DNS + private-range blocking) on EVERY hop.
      const ssrfOpts: Parameters<typeof assertSafeUrl>[1] = {
        ...(options.allowHttp ? { allowHttp: true } : {}),
        ...(options.resolver ? { resolver: options.resolver } : {}),
        ...(options.allowHosts ? { allowHosts: options.allowHosts } : {}),
      };
      const url = await assertSafeUrl(current, ssrfOpts);

      // 2. Domain binding (every hop must stay on the selected site).
      if (options.bindToSite && !isSameSite(url, options.bindToSite)) {
        throw Errors.validation("Request left the selected website's domain", {
          reason: "target_not_allowed",
          url: url.toString(),
        });
      }

      // 3. Send with timeout.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: FetchHttpResponse;
      try {
        res = await this.transport.send({
          url: url.toString(),
          method,
          headers: { accept: "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.8" },
          signal: controller.signal,
        });
      } catch (e) {
        if (e instanceof AppError) throw e;
        if (controller.signal.aborted) {
          throw Errors.timeout(`Request to ${url.hostname} timed out after ${timeoutMs}ms`);
        }
        throw Errors.providerUnavailable(
          `Fetch failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      } finally {
        clearTimeout(timer);
      }

      // 4. Follow redirects manually (re-validated at the top of the loop).
      if (res.status >= 300 && res.status < 400 && res.headers["location"]) {
        if (redirects >= maxRedirects) {
          throw Errors.validation(`Too many redirects (> ${maxRedirects})`);
        }
        const next = resolveHref(res.headers["location"], url);
        if (!next) throw Errors.validation("Invalid redirect location");
        current = next.toString();
        redirects += 1;
        continue;
      }

      // 5. Content-type validation (when requested).
      if (options.expectContentTypes && res.status < 400) {
        const ct = (res.headers["content-type"] ?? "").toLowerCase();
        const ok = options.expectContentTypes.some((t) => ct.includes(t));
        if (!ok) {
          throw Errors.validation(`Unexpected content-type '${ct || "unknown"}'`, {
            reason: "content_type",
            expected: options.expectContentTypes,
          });
        }
      }

      const bytes = Buffer.byteLength(res.body, "utf8");
      return {
        finalUrl: url.toString(),
        status: res.status,
        headers: res.headers,
        body: res.body,
        redirects,
        bytes,
      };
    }
  }
}
