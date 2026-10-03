import { describe, expect, it } from "vitest";
import { availableFields, buildReportQuery } from "./reporting.js";

// UNIT — validated reporting query model (§16–§17, §47)
describe("buildReportQuery", () => {
  it("compiles a valid campaign report with a preset date range", () => {
    const { gaql } = buildReportQuery({
      resource: "campaign",
      fields: ["campaign_name", "clicks", "cost"],
      dateRange: "LAST_30_DAYS",
    });
    expect(gaql).toContain("SELECT campaign.name, metrics.clicks, metrics.cost_micros");
    expect(gaql).toContain("FROM campaign");
    expect(gaql).toContain("segments.date DURING LAST_30_DAYS");
    expect(gaql).toContain("LIMIT");
  });

  it("rejects a field not on the resource allowlist (anti-injection)", () => {
    expect(() =>
      buildReportQuery({ resource: "campaign", fields: ["campaign.name FROM x; DROP"], dateRange: "TODAY" }),
    ).toThrow(/not available/);
  });

  it("requires start/end for a CUSTOM range", () => {
    expect(() =>
      buildReportQuery({ resource: "campaign", fields: ["clicks"], dateRange: "CUSTOM" }),
    ).toThrow(/requires startDate and endDate/);
  });

  it("validates custom date ordering and max span", () => {
    expect(() =>
      buildReportQuery({ resource: "campaign", fields: ["clicks"], dateRange: "CUSTOM", startDate: "2026-02-01", endDate: "2026-01-01" }),
    ).toThrow(/on or before/);
    expect(() =>
      buildReportQuery({ resource: "campaign", fields: ["clicks"], dateRange: "CUSTOM", startDate: "2020-01-01", endDate: "2026-01-01" }),
    ).toThrow(/too large/);
  });

  it("compiles a CUSTOM range into a BETWEEN clause", () => {
    const { gaql } = buildReportQuery({
      resource: "campaign",
      fields: ["clicks"],
      dateRange: "CUSTOM",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });
    expect(gaql).toContain("segments.date BETWEEN '2026-01-01' AND '2026-01-31'");
  });

  it("maps ordering through the allowlist", () => {
    const { gaql } = buildReportQuery({
      resource: "campaign",
      fields: ["campaign_name", "clicks"],
      dateRange: "TODAY",
      orderBy: { field: "clicks", direction: "DESC" },
    });
    expect(gaql).toContain("ORDER BY metrics.clicks DESC");
  });

  it("exposes allowlisted fields per resource", () => {
    expect(availableFields("keyword_view")).toContain("keyword_text");
  });
});
