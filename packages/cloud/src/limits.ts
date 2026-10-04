/** Bounded list traversal shared by cloud providers. Never unbounded. */
export const CLOUD_LIST_LIMITS = {
  maxPages: 10,
  maxItems: 500,
} as const;

/** Metric/health history cap. "Last 10 years" is not a valid query. */
export const CLOUD_METRIC_LIMITS = {
  maxWindowMs: 7 * 24 * 60 * 60 * 1000,
  maxDatapoints: 500,
  minPeriodSeconds: 60,
  maxPeriodSeconds: 86_400,
} as const;

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

/**
 * Follow a cursor until the page cap or the item cap. The next page is not
 * requested once either cap is hit.
 */
export async function collectPages<T>(args: {
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly load: (cursor?: string) => Promise<Page<T>>;
}): Promise<T[]> {
  const maxPages = args.maxPages ?? CLOUD_LIST_LIMITS.maxPages;
  const maxItems = args.maxItems ?? CLOUD_LIST_LIMITS.maxItems;
  const out: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages && out.length < maxItems; page += 1) {
    const res = await args.load(cursor);
    for (const item of res.items) {
      if (out.length >= maxItems) return out;
      out.push(item);
    }
    if (!res.nextCursor) return out;
    cursor = res.nextCursor;
  }
  return out;
}
