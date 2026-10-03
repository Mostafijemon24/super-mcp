import { describe, expect, it } from "vitest";
import {
  GoogleAdsCustomerResolver,
  parseAccessibleCustomers,
  parseCustomerClients,
  type CustomerHierarchy,
} from "./customer-resolver.js";

// UNIT — MCC/customer resolution (§8–§10, §46)
describe("customer resolver parsing", () => {
  it("parses accessible customer resource names to ids", () => {
    expect(
      parseAccessibleCustomers({ resourceNames: ["customers/1234567890", "customers/999"] }),
    ).toEqual(["1234567890", "999"]);
  });

  it("ignores malformed resource names", () => {
    expect(parseAccessibleCustomers({ resourceNames: ["garbage", "customers/abc"] })).toEqual([]);
  });

  it("parses a customer_client hierarchy response", () => {
    const nodes = parseCustomerClients(
      {
        results: [
          { customerClient: { id: "100", manager: true, level: 0, descriptiveName: "MCC" } },
          { customerClient: { id: "200", manager: false, level: 1, descriptiveName: "Child" } },
        ],
      },
      "100",
    );
    expect(nodes).toHaveLength(2);
    expect(nodes.find((n) => n.id === "200")?.parentId).toBe("100");
  });
});

const HIERARCHY: CustomerHierarchy = {
  customers: [
    { id: "100", resourceName: "customers/100", manager: true, level: 0 },
    { id: "200", resourceName: "customers/200", manager: false, level: 1, parentId: "100", descriptiveName: "ACME USA" },
    { id: "300", resourceName: "customers/300", manager: false, level: 1, parentId: "100", descriptiveName: "ACME Roofing" },
  ],
};

describe("resolveTarget (deterministic, never silent — §9)", () => {
  it("returns the single operable account when there is exactly one", () => {
    const single: CustomerHierarchy = { customers: [HIERARCHY.customers[1]!] };
    expect(GoogleAdsCustomerResolver.resolveTarget(single).id).toBe("200");
  });

  it("requires input when multiple operable accounts exist", () => {
    expect(() => GoogleAdsCustomerResolver.resolveTarget(HIERARCHY)).toThrowError(
      expect.objectContaining({ code: "REQUIRES_INPUT" }),
    );
  });

  it("validates an explicit customer against the accessible hierarchy", () => {
    expect(GoogleAdsCustomerResolver.resolveTarget(HIERARCHY, "300").descriptiveName).toBe("ACME Roofing");
  });

  it("returns NOT_FOUND for an inaccessible customer (no existence leak)", () => {
    expect(() => GoogleAdsCustomerResolver.resolveTarget(HIERARCHY, "999")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("rejects a malformed customer id", () => {
    expect(() => GoogleAdsCustomerResolver.resolveTarget(HIERARCHY, "abc")).toThrowError(
      expect.objectContaining({ code: "VALIDATION" }),
    );
  });

  it("resolves the MCC login-customer-id for a child account", () => {
    const node = GoogleAdsCustomerResolver.resolveTarget(HIERARCHY, "200");
    expect(GoogleAdsCustomerResolver.loginCustomerIdFor(node)).toBe("100");
  });

  it("returns NOT_FOUND when no operable accounts exist", () => {
    const onlyManager: CustomerHierarchy = { customers: [HIERARCHY.customers[0]!] };
    expect(() => GoogleAdsCustomerResolver.resolveTarget(onlyManager)).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });
});
