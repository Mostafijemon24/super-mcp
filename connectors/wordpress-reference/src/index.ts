import {
  InMemoryNonceStore,
  signResponse,
  verifyRequest,
  type NonceStore,
} from "@super-mcp/connector-protocol";

/**
 * Reference WordPress connector (TypeScript).
 *
 * A faithful, PROTOCOL-COMPLETE but DELIBERATELY DUMB stand-in for the PHP
 * plugin, used for end-to-end tests. It demonstrates the connector trust
 * boundary: it verifies every signed request, executes only ALLOWLISTED ops,
 * holds NO Super MCP intelligence (no diagnosis/planning logic), and signs its
 * responses. Its site state is REAL and mutable, so repairs genuinely change
 * state and independent verification observes the true result.
 */

export interface PluginState {
  active: boolean;
  fatal: boolean;
}

export interface SiteState {
  siteUrl: string;
  wpVersion: string;
  phpVersion: string;
  connectorVersion: string;
  siteIdentity: string;
  isMultisite: boolean;
  activeTheme: string;
  plugins: Record<string, PluginState>;
  permalinksOk: boolean;
  cacheFresh: boolean;
  https: boolean;
  dbOk: boolean;
  phpOutdated: boolean;
  wpOutdated: boolean;
}

function defaultState(siteUrl: string): SiteState {
  return {
    siteUrl,
    wpVersion: "6.5.2",
    phpVersion: "8.2.10",
    connectorVersion: "1.0.0",
    siteIdentity: "ref-site-identity",
    isMultisite: false,
    activeTheme: "twentytwentyfour",
    plugins: {
      "good-plugin/good-plugin.php": { active: true, fatal: false },
      "broken-plugin/broken-plugin.php": { active: true, fatal: true },
    },
    // A deliberately-degraded site so diagnosis has something real to find.
    permalinksOk: false,
    cacheFresh: false,
    https: true,
    dbOk: true,
    phpOutdated: false,
    wpOutdated: false,
  };
}

interface HttpReq {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
interface HttpRes {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface ReferenceConnectorOptions {
  secret: string;
  connectionId: string;
  siteUrl?: string;
  state?: Partial<SiteState>;
  /** When false, repairs report success but DO NOT change state (to exercise
   *  the server's independent verification catching a lying connector). */
  repairsEffective?: boolean;
  nonceStore?: NonceStore;
  /** Override advertised capabilities (defaults to the full set). */
  capabilities?: readonly string[];
}

const DEFAULT_CAPABILITIES = ["site.info", "health.check", "repair.apply", "heartbeat"] as const;

export class ReferenceConnector {
  readonly state: SiteState;
  private readonly secret: string;
  private readonly connectionId: string;
  private readonly repairsEffective: boolean;
  private readonly nonceStore: NonceStore;

  constructor(options: ReferenceConnectorOptions) {
    this.secret = options.secret;
    this.connectionId = options.connectionId;
    this.repairsEffective = options.repairsEffective ?? true;
    this.nonceStore = options.nonceStore ?? new InMemoryNonceStore();
    this.capabilities = options.capabilities ?? DEFAULT_CAPABILITIES;
    this.state = { ...defaultState(options.siteUrl ?? "https://ref.example.com"), ...options.state };
  }

  /** ConnectorTransport-compatible entrypoint. */
  send = async (req: HttpReq): Promise<HttpRes> => {
    const path = new URL(req.url).pathname;
    let nonce: string;
    try {
      const verified = await verifyRequest({
        secret: this.secret,
        method: req.method,
        path,
        headers: req.headers,
        rawBody: req.body,
        nonceStore: this.nonceStore,
      });
      nonce = verified.nonce;
    } catch {
      // Unsigned/invalid request → reject without a signed body.
      return { status: 401, headers: {}, body: JSON.stringify({ ok: false, error: { code: "UNAUTHORIZED" } }) };
    }

    let status = 200;
    let envelope: Record<string, unknown>;
    try {
      const parsed = JSON.parse(req.body) as { op?: string; params?: Record<string, unknown> };
      envelope = { ok: true, data: this.dispatch(parsed.op, parsed.params ?? {}) };
    } catch (e) {
      status = 400;
      envelope = {
        ok: false,
        error: { code: "INVALID", message: e instanceof Error ? e.message : "bad request" },
      };
    }

    const signed = signResponse({
      secret: this.secret,
      connectionId: this.connectionId,
      requestNonce: nonce,
      status,
      body: envelope,
    });
    return { status, headers: signed.headers, body: signed.rawBody };
  };

  private dispatch(op: string | undefined, params: Record<string, unknown>): unknown {
    switch (op) {
      case "site.info":
        return this.siteInfo();
      case "health.check":
        return this.health();
      case "repair.apply":
        return this.repair(params);
      default:
        throw new Error(`Unsupported op '${op ?? "(none)"}'`);
    }
  }

  /** Capabilities this connector advertises (negotiated at pairing / in site.info). */
  readonly capabilities: readonly string[];

  private siteInfo(): unknown {
    return {
      siteUrl: this.state.siteUrl,
      wpVersion: this.state.wpVersion,
      phpVersion: this.state.phpVersion,
      connectorVersion: this.state.connectorVersion,
      siteIdentity: this.state.siteIdentity,
      isMultisite: this.state.isMultisite,
      activeTheme: this.state.activeTheme,
      capabilities: this.capabilities,
      activePlugins: Object.entries(this.state.plugins)
        .filter(([, p]) => p.active)
        .map(([name]) => name),
    };
  }

  private health(): unknown {
    const s = this.state;
    const fatalPlugin = Object.entries(s.plugins).find(([, p]) => p.active && p.fatal)?.[0];
    const checks = [
      { id: "permalinks", status: s.permalinksOk ? "PASS" : "FAIL", label: "Permalinks resolve" },
      { id: "object_cache", status: s.cacheFresh ? "PASS" : "WARN", label: "Object cache" },
      {
        id: "plugin_fatal",
        status: fatalPlugin ? "FAIL" : "PASS",
        label: "Plugin fatals",
        ...(fatalPlugin ? { evidence: { plugin: fatalPlugin } } : {}),
      },
      { id: "php_version", status: s.phpOutdated ? "WARN" : "PASS", label: "PHP version", value: s.phpVersion },
      { id: "wp_version", status: s.wpOutdated ? "WARN" : "PASS", label: "WordPress version", value: s.wpVersion },
      { id: "https", status: s.https ? "PASS" : "FAIL", label: "HTTPS" },
      { id: "db_connectivity", status: s.dbOk ? "PASS" : "FAIL", label: "Database connectivity" },
    ];
    return { checks, generatedAt: new Date().toISOString() };
  }

  private repair(params: Record<string, unknown>): unknown {
    const action = params.action as string | undefined;
    const actionParams = (params.params ?? {}) as Record<string, unknown>;
    const s = this.state;
    switch (action) {
      case "flush_rewrite_rules": {
        const before = { permalinksOk: s.permalinksOk };
        if (this.repairsEffective) s.permalinksOk = true;
        return { action, applied: true, before, after: { permalinksOk: s.permalinksOk } };
      }
      case "flush_cache": {
        const before = { cacheFresh: s.cacheFresh };
        if (this.repairsEffective) s.cacheFresh = true;
        return { action, applied: true, before, after: { cacheFresh: s.cacheFresh } };
      }
      case "deactivate_plugin": {
        const plugin = String(actionParams.plugin ?? "");
        const entry = s.plugins[plugin];
        const before = { active: entry?.active ?? null };
        if (entry && this.repairsEffective) {
          entry.active = false;
          entry.fatal = false;
        }
        return { action, applied: true, before, after: { active: s.plugins[plugin]?.active ?? null } };
      }
      default:
        throw new Error(`Unsupported repair action '${action ?? "(none)"}'`);
    }
  }
}
