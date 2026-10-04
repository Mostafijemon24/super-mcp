import { describe, expect, it } from "vitest";
import { MetaBusinessResolver, parseBusinesses } from "./business-resolver.js";
import { MetaAdAccountResolver, parseAdAccounts } from "./account-resolver.js";

describe("business resolution (§9, §56)", () => {
  const businesses = parseBusinesses(
    { data: [{ id: "100", name: "Acme" }, { id: "200", name: "Globex" }] },
    "conn_1",
  );

  it("parses + normalizes businesses", () => {
    expect(businesses).toHaveLength(2);
    expect(businesses[0]).toMatchObject({ id: "100", name: "Acme", connectionId: "conn_1" });
  });

  it("requires explicit input when multiple exist (never silently picks)", () => {
    expect(() => MetaBusinessResolver.resolve(businesses)).toThrowError(
      expect.objectContaining({ code: "REQUIRES_INPUT" }),
    );
  });

  it("resolves a single business automatically", () => {
    const one = parseBusinesses({ data: [{ id: "100", name: "Acme" }] }, "c");
    expect(MetaBusinessResolver.resolve(one).id).toBe("100");
  });

  it("validates an explicit id against the accessible set (NOT_FOUND otherwise)", () => {
    expect(MetaBusinessResolver.resolve(businesses, "200").name).toBe("Globex");
    expect(() => MetaBusinessResolver.resolve(businesses, "999")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});

describe("ad account resolution (§10, §11, §52, §56)", () => {
  const accounts = parseAdAccounts(
    {
      data: [
        { account_id: "111", name: "ACME US", currency: "USD", account_status: 1 },
        { account_id: "222", name: "ACME EU", currency: "EUR", account_status: 1 },
      ],
    },
    "conn_1",
  );

  it("normalizes act_ ids + currency", () => {
    expect(accounts[0]).toMatchObject({ id: "111", actId: "act_111", currency: "USD" });
  });

  it("requires explicit selection when multiple exist (never first/newest/largest)", () => {
    expect(() => MetaAdAccountResolver.resolveTarget(accounts)).toThrowError(
      expect.objectContaining({ code: "REQUIRES_INPUT" }),
    );
  });

  it("resolves an explicit account id in act_ or bare form", () => {
    expect(MetaAdAccountResolver.resolveTarget(accounts, "act_222").id).toBe("222");
    expect(MetaAdAccountResolver.resolveTarget(accounts, "111").name).toBe("ACME US");
  });

  it("returns NOT_FOUND for an inaccessible account (no existence leak)", () => {
    expect(() => MetaAdAccountResolver.resolveTarget(accounts, "999")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("rejects a malformed account id", () => {
    expect(() => MetaAdAccountResolver.resolveTarget(accounts, "act_abc")).toThrowError(
      expect.objectContaining({ code: "VALIDATION" }),
    );
  });
});
