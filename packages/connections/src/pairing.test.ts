import { describe, expect, it } from "vitest";
import {
  PAIRING_TOKEN_PREFIX,
  generatePairingToken,
  hashPairingToken,
  isWellFormedPairingToken,
  pairingHashEquals,
} from "./pairing.js";

describe("pairing tokens", () => {
  it("generates a prefixed high-entropy token and stores only its hash", () => {
    const t = generatePairingToken();
    expect(t.token.startsWith(PAIRING_TOKEN_PREFIX)).toBe(true);
    expect(t.token.length).toBeGreaterThan(40);
    expect(t.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.tokenHash).not.toContain(t.token);
    expect(t.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("produces unique tokens", () => {
    const a = generatePairingToken();
    const b = generatePairingToken();
    expect(a.token).not.toBe(b.token);
    expect(a.tokenHash).not.toBe(b.tokenHash);
  });

  it("hash is deterministic and matches generated hash", () => {
    const t = generatePairingToken();
    expect(hashPairingToken(t.token)).toBe(t.tokenHash);
  });

  it("respects a custom short TTL", () => {
    const t = generatePairingToken(1000);
    const delta = t.expiresAt.getTime() - Date.now();
    expect(delta).toBeLessThanOrEqual(1000);
    expect(delta).toBeGreaterThan(0);
  });

  it("validates token shape", () => {
    expect(isWellFormedPairingToken(generatePairingToken().token)).toBe(true);
    expect(isWellFormedPairingToken("nope")).toBe(false);
    expect(isWellFormedPairingToken(123)).toBe(false);
    expect(isWellFormedPairingToken(`${PAIRING_TOKEN_PREFIX}short`)).toBe(false);
  });

  it("compares hashes in constant time", () => {
    const t = generatePairingToken();
    expect(pairingHashEquals(t.tokenHash, t.tokenHash)).toBe(true);
    expect(pairingHashEquals(t.tokenHash, hashPairingToken("other"))).toBe(false);
  });
});
