import { describe, expect, it } from "vitest";
import { TenantCache } from "./cache.js";

describe("TenantCache — tenant isolation + freshness (UNIT, §61)", () => {
  it("never returns org B's value for an org A key", async () => {
    const cache = new TenantCache();
    const keyA = TenantCache.key("org-a", "page", "https://x/");
    const keyB = TenantCache.key("org-b", "page", "https://x/");
    cache.set(keyA, { v: "A-data" }, 60_000);
    expect(cache.get<{ v: string }>(keyA)?.value.v).toBe("A-data");
    // Same resource, different tenant → distinct key → miss.
    expect(cache.get(keyB)).toBeUndefined();
  });

  it("marks entries stale past their TTL", () => {
    let now = 1_000_000;
    const cache = new TenantCache({ now: () => now });
    const k = TenantCache.key("org-a", "r");
    cache.set(k, 42, 1000);
    expect(cache.get<number>(k)?.stale).toBe(false);
    now += 2000;
    const got = cache.get<number>(k);
    expect(got?.stale).toBe(true);
    expect(got?.fromCache).toBe(true);
  });

  it("getOrLoad caches on miss and serves fresh from cache", async () => {
    let calls = 0;
    const cache = new TenantCache();
    const k = TenantCache.key("org-a", "r2");
    const first = await cache.getOrLoad(k, 60_000, async () => {
      calls += 1;
      return "loaded";
    });
    expect(first.fromCache).toBe(false);
    const second = await cache.getOrLoad(k, 60_000, async () => {
      calls += 1;
      return "loaded-again";
    });
    expect(second.fromCache).toBe(true);
    expect(second.value).toBe("loaded");
    expect(calls).toBe(1);
  });
});
