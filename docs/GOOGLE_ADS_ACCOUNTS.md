# Google Ads — Accounts, MCC Hierarchy & Target Resolution

A single Super MCP organization may hold **multiple** Google Ads connections,
each of which may expose **multiple** accessible customers, manager accounts
(MCC), and child accounts. Nothing here assumes "one org = one account" or "the
first accessible customer is the right one."

## Discovery

`GoogleAdsCustomerResolver.discover(accessToken)`:

1. Calls `customers:listAccessibleCustomers` to get the directly accessible
   customer resource names.
2. For each accessible customer, runs the `customer_client` GAQL query to expand
   the **hierarchy** (manager/child relationships, levels, descriptive names,
   manager flags), de-duplicating across overlapping trees.
3. Returns a `CustomerHierarchy` — a set of `CustomerNode`s with parent/manager
   linkage.

The discovered hierarchy is persisted on the connection's `account` JSONB
(`GoogleAdsAccount extends ConnectionAccount`), so later calls don't re-discover
unnecessarily. No new entity table is introduced for this.

## Target resolution (deterministic)

`GoogleAdsService.resolveTarget(principal, selector)` → `ResolvedTarget`
(`{ customer, loginCustomerId? }`). Resolution is **deterministic** and never
silently guesses:

| Situation | Behavior |
| --- | --- |
| `customerId` supplied | Validate against the connection's accessible hierarchy. Accessible → use it. Inaccessible → `NOT_FOUND`. |
| A customer was previously **selected** | Use the selected customer. |
| Exactly one **operable** (non-manager) customer | Use it. |
| Multiple operable customers, none selected | `REQUIRES_INPUT` with the list of options. **Never** auto-pick. |
| No operable customers | `NOT_FOUND`. |

`operableCustomers()` filters out pure manager (MCC) accounts, which cannot hold
campaigns themselves.

## login-customer-id

When the resolved target is a **child** of a manager account, the API requires
the `login-customer-id` header to be the manager in the access path.
`loginCustomerIdFor(node)` returns the parent manager id, and the service passes
it to `GoogleAdsClient` as `loginCustomerId`. This prevents "customer not found /
not accessible" errors on MCC-managed accounts.

## Customer-ID security (IDOR-safe)

AI-supplied `customerId` values are **always** validated against the specific
connection's accessible hierarchy:

- Inaccessible / unknown ids → `NOT_FOUND`.
- The error does **not** reveal whether the customer exists under some *other*
  org's connection — we never leak cross-tenant existence.
- Tenant isolation is enforced at the data layer: `PgConnectionStore` filters
  every query by `organization_id`, and PostgreSQL RLS backs it. A connection id
  from org A returns `undefined` for org B (proved by the DB isolation test).

## Selection UX (minimal)

- `GET /connections/google-ads` lists connections and their selected customer.
- `POST /connections/google-ads/:id/select` sets the target customer (validated
  against the hierarchy) and persists it via `ConnectionManager.updateAccount`.

Tools: `googleads.accounts.list`, `googleads.accounts.hierarchy`,
`googleads.account.get`.
