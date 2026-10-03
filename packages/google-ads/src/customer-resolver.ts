import { z } from "zod";
import { Errors } from "@super-mcp/core";
import type { GoogleAdsClient } from "./client.js";

/**
 * MCC / customer hierarchy resolution (§8–§10).
 *
 * Resolves the accounts a connection can access, builds the manager→client
 * hierarchy, and resolves a deterministic target customer. A customer id
 * supplied by the AI is NEVER trusted on format alone — it is validated against
 * the connection's known accessible hierarchy (§10). Ambiguity → REQUIRES_INPUT;
 * an inaccessible/unknown id → NOT_FOUND (never leaking whether it exists under
 * another connection or tenant).
 */

export interface CustomerNode {
  readonly id: string;
  readonly resourceName: string;
  readonly descriptiveName?: string;
  readonly manager: boolean;
  readonly level?: number;
  /** The manager account id under which this account was discovered. */
  readonly parentId?: string;
  readonly currencyCode?: string;
  readonly timeZone?: string;
  readonly status?: string;
}

export interface CustomerHierarchy {
  readonly customers: readonly CustomerNode[];
}

const CUSTOMER_ID_RE = /^\d{1,15}$/;

/** GAQL for the account hierarchy (read-only, fixed — never AI-supplied). */
export const CUSTOMER_CLIENT_QUERY = `
  SELECT
    customer_client.id,
    customer_client.descriptive_name,
    customer_client.manager,
    customer_client.level,
    customer_client.currency_code,
    customer_client.time_zone,
    customer_client.status,
    customer_client.resource_name
  FROM customer_client
`.trim();

const AccessibleSchema = z.object({
  resourceNames: z.array(z.string()).optional(),
});

/** Parse `customers:listAccessibleCustomers` → bare customer ids. */
export function parseAccessibleCustomers(data: unknown): string[] {
  const parsed = AccessibleSchema.safeParse(data);
  if (!parsed.success) return [];
  const out: string[] = [];
  for (const rn of parsed.data.resourceNames ?? []) {
    const id = rn.split("/")[1];
    if (id && CUSTOMER_ID_RE.test(id)) out.push(id);
  }
  return out;
}

const SearchRowSchema = z.object({
  customerClient: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      descriptiveName: z.string().optional(),
      manager: z.boolean().optional(),
      level: z.union([z.string(), z.number()]).optional(),
      currencyCode: z.string().optional(),
      timeZone: z.string().optional(),
      status: z.string().optional(),
      resourceName: z.string().optional(),
    })
    .optional(),
});
const SearchResponseSchema = z.object({
  results: z.array(SearchRowSchema).optional(),
});

function toNum(v: string | number | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Parse a `customer_client` search response into hierarchy nodes. */
export function parseCustomerClients(data: unknown, parentManagerId: string): CustomerNode[] {
  const parsed = SearchResponseSchema.safeParse(data);
  if (!parsed.success) return [];
  const nodes: CustomerNode[] = [];
  for (const row of parsed.data.results ?? []) {
    const cc = row.customerClient;
    if (!cc?.id) continue;
    const id = String(cc.id);
    if (!CUSTOMER_ID_RE.test(id)) continue;
    const level = toNum(cc.level);
    nodes.push({
      id,
      resourceName: cc.resourceName ?? `customers/${id}`,
      ...(cc.descriptiveName ? { descriptiveName: cc.descriptiveName } : {}),
      manager: cc.manager ?? false,
      ...(level !== undefined ? { level } : {}),
      // level 0 is the queried account itself; deeper accounts hang off it.
      ...(level && level > 0 ? { parentId: parentManagerId } : {}),
      ...(cc.currencyCode ? { currencyCode: cc.currencyCode } : {}),
      ...(cc.timeZone ? { timeZone: cc.timeZone } : {}),
      ...(cc.status ? { status: cc.status } : {}),
    });
  }
  return nodes;
}

export class GoogleAdsCustomerResolver {
  constructor(private readonly client: GoogleAdsClient) {}

  /**
   * Discover the full accessible hierarchy: list accessible customers, then
   * expand each via a `customer_client` query (which returns the account plus any
   * descendants when it is a manager). Nodes are de-duplicated by id.
   */
  async discover(accessToken: string): Promise<CustomerHierarchy> {
    const accessible = parseAccessibleCustomers(
      (await this.client.listAccessibleCustomers(accessToken)).data,
    );
    const byId = new Map<string, CustomerNode>();
    for (const rootId of accessible) {
      let rows: CustomerNode[] = [];
      try {
        const res = await this.client.search(
          { accessToken, customerId: rootId, loginCustomerId: rootId },
          CUSTOMER_CLIENT_QUERY,
        );
        rows = parseCustomerClients(res.data, rootId);
      } catch {
        // A non-manager leaf may reject the hierarchy query or an account may be
        // temporarily inaccessible; fall back to recording the root itself.
        rows = [{ id: rootId, resourceName: `customers/${rootId}`, manager: false, level: 0 }];
      }
      if (rows.length === 0) {
        rows = [{ id: rootId, resourceName: `customers/${rootId}`, manager: false, level: 0 }];
      }
      for (const node of rows) {
        // Prefer a node that carries a parent (richer context) over a bare root.
        const existing = byId.get(node.id);
        if (!existing || (!existing.parentId && node.parentId)) byId.set(node.id, node);
      }
    }
    return { customers: [...byId.values()] };
  }

  /** The operable (non-manager) accounts — campaigns live only under these. */
  static operableCustomers(hierarchy: CustomerHierarchy): CustomerNode[] {
    return hierarchy.customers.filter((c) => !c.manager);
  }

  /** Find an accessible node by id, or undefined. */
  static findAccessible(
    hierarchy: CustomerHierarchy,
    customerId: string,
  ): CustomerNode | undefined {
    const id = customerId.replace(/-/g, "");
    return hierarchy.customers.find((c) => c.id === id);
  }

  /**
   * Deterministically resolve a target customer (§9, §10). Never silently picks:
   *  - explicit id → validated against the accessible hierarchy (NOT_FOUND if not)
   *  - exactly one operable account → that account
   *  - multiple → REQUIRES_INPUT with the concrete options
   *  - none → NOT_FOUND
   */
  static resolveTarget(
    hierarchy: CustomerHierarchy,
    requestedCustomerId?: string,
  ): CustomerNode {
    if (requestedCustomerId) {
      const id = requestedCustomerId.replace(/-/g, "");
      if (!CUSTOMER_ID_RE.test(id)) {
        throw Errors.validation(`Malformed customer id '${requestedCustomerId}'`);
      }
      const node = GoogleAdsCustomerResolver.findAccessible(hierarchy, id);
      if (!node) {
        // Do not reveal whether the id exists elsewhere.
        throw Errors.notFound(`Customer '${requestedCustomerId}' is not accessible to this connection`);
      }
      return node;
    }

    const operable = GoogleAdsCustomerResolver.operableCustomers(hierarchy);
    if (operable.length === 0) {
      throw Errors.notFound("No operable Google Ads customer accounts are accessible");
    }
    if (operable.length === 1) {
      return operable[0]!;
    }
    throw Errors.requiresInput("Multiple Google Ads accounts are available; specify customerId", {
      accounts: operable.map((c) => ({
        customerId: c.id,
        name: c.descriptiveName ?? `Customer ${c.id}`,
      })),
    });
  }

  /** The login-customer-id (MCC) to send for a target, if it is a child account. */
  static loginCustomerIdFor(node: CustomerNode): string | undefined {
    return node.parentId;
  }
}
