import { describe, expect, it } from "vitest";
import { buildInsightsParams, parseInsights } from "./insights.js";

describe("Meta insights query model (§15–§17, §58)", () => {
  it("builds params for a valid preset query", () => {
    const { params } = buildInsightsParams({
      level: "campaign",
      metrics: ["spend", "impressions", "clicks"],
      datePreset: "LAST_30_DAYS",
    });
    expect(params.level).toBe("campaign");
    expect(params.fields).toBe("spend,impressions,clicks");
    expect(params.date_preset).toBe("last_30d");
    expect(params.limit).toBe("100");
  });

  it("maps a CUSTOM range to time_range and never alters it", () => {
    const { params, context } = buildInsightsParams({
      level: "account",
      metrics: ["spend"],
      datePreset: "CUSTOM",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
    });
    expect(params.time_range).toBe(JSON.stringify({ since: "2026-01-01", until: "2026-01-31" }));
    expect(context.since).toBe("2026-01-01");
    expect(context.until).toBe("2026-01-31");
    expect(params.date_preset).toBeUndefined();
  });

  it("rejects an invalid metric", () => {
    expect(() => buildInsightsParams({ level: "ad", metrics: ["cost_of_everything"] })).toThrow(
      /not available/u,
    );
  });

  it("rejects an invalid level via schema", () => {
    expect(() =>
      buildInsightsParams({ level: "galaxy" as unknown as "ad", metrics: ["spend"] }),
    ).toThrow();
  });

  it("rejects an excessive custom range and a reversed range", () => {
    expect(() =>
      buildInsightsParams({
        level: "account",
        metrics: ["spend"],
        datePreset: "CUSTOM",
        startDate: "2020-01-01",
        endDate: "2026-01-01",
      }),
    ).toThrow(/too large/u);
    expect(() =>
      buildInsightsParams({
        level: "account",
        metrics: ["spend"],
        datePreset: "CUSTOM",
        startDate: "2026-02-01",
        endDate: "2026-01-01",
      }),
    ).toThrow(/on or before/u);
  });

  it("allowlists breakdowns and serializes them", () => {
    const { params } = buildInsightsParams({
      level: "campaign",
      metrics: ["spend"],
      breakdowns: ["age", "gender"],
    });
    expect(params.breakdowns).toBe("age,gender");
  });

  it("normalizes numeric metrics and preserves structured ones (§16)", () => {
    const rows = parseInsights({
      data: [
        {
          spend: "123.45",
          impressions: "1000",
          actions: [{ action_type: "purchase", value: "3" }],
          campaign_id: "555",
        },
      ],
    });
    expect(rows[0]!.spend).toBe(123.45);
    expect(rows[0]!.impressions).toBe(1000);
    expect(typeof rows[0]!.actions).toBe("string"); // structured, not flattened
    expect(rows[0]!.campaign_id).toBe("555");
  });

  it("returns an empty array for empty results", () => {
    expect(parseInsights({ data: [] })).toEqual([]);
    expect(parseInsights({})).toEqual([]);
  });
});
