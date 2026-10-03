import { describe, expect, it } from "vitest";
import { assertProtocolCompatibility, checkProtocolCompatibility } from "./version.js";
import { PROTOCOL_VERSION } from "./constants.js";

describe("protocol version compatibility", () => {
  it("accepts the current version", () => {
    expect(checkProtocolCompatibility(PROTOCOL_VERSION)).toEqual({ ok: true, version: PROTOCOL_VERSION });
    expect(assertProtocolCompatibility(PROTOCOL_VERSION)).toBe(PROTOCOL_VERSION);
  });

  it("treats a missing version as unsupported", () => {
    const r = checkProtocolCompatibility(undefined);
    expect(r).toMatchObject({ ok: false, code: "PROTOCOL_VERSION_UNSUPPORTED" });
  });

  it("asks an older connector to upgrade", () => {
    const r = checkProtocolCompatibility("0");
    expect(r).toMatchObject({ ok: false, code: "CONNECTOR_UPGRADE_REQUIRED" });
    expect(() => assertProtocolCompatibility("0")).toThrowError();
  });

  it("rejects a newer version as unsupported", () => {
    const r = checkProtocolCompatibility("2");
    expect(r).toMatchObject({ ok: false, code: "PROTOCOL_VERSION_UNSUPPORTED" });
  });

  it("rejects a malformed version", () => {
    const r = checkProtocolCompatibility("abc");
    expect(r).toMatchObject({ ok: false, code: "PROTOCOL_VERSION_UNSUPPORTED" });
  });

  it("throws the matching typed AppError codes", () => {
    expect(() => assertProtocolCompatibility("0")).toThrowError(/upgrade/i);
    try {
      assertProtocolCompatibility("2");
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as { code?: string }).code).toBe("PROTOCOL_VERSION_UNSUPPORTED");
    }
    try {
      assertProtocolCompatibility("0");
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as { code?: string }).code).toBe("CONNECTOR_UPGRADE_REQUIRED");
    }
  });
});
