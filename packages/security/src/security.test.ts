import { describe, expect, it } from "vitest";
import {
  CredentialVault,
  EnvelopeCipher,
  InMemoryVaultStore,
  createRedactor,
  redact,
  safeEqual,
} from "./index.js";

const masterKey = EnvelopeCipher.generateMasterKey();

describe("EnvelopeCipher", () => {
  it("round-trips plaintext", () => {
    const cipher = new EnvelopeCipher({ masterKeyBase64: masterKey });
    const env = cipher.encrypt("super-secret-token");
    expect(env.ct).not.toContain("super-secret-token");
    expect(cipher.decrypt(env)).toBe("super-secret-token");
  });

  it("enforces AAD binding", () => {
    const cipher = new EnvelopeCipher({ masterKeyBase64: masterKey });
    const env = cipher.encrypt("secret", "org1:ref");
    expect(() => cipher.decrypt(env, "org2:ref")).toThrow(/AAD mismatch/);
  });

  it("fails authentication on tampered ciphertext", () => {
    const cipher = new EnvelopeCipher({ masterKeyBase64: masterKey });
    const env = cipher.encrypt("secret");
    const tampered = { ...env, ct: Buffer.from("tampered").toString("base64") };
    expect(() => cipher.decrypt(tampered)).toThrow();
  });

  it("rejects wrong-size master key", () => {
    expect(() => new EnvelopeCipher({ masterKeyBase64: "c2hvcnQ=" })).toThrow(/32 bytes/);
  });
});

describe("CredentialVault", () => {
  it("stores, reveals, rotates and enforces tenant isolation", async () => {
    const cipher = new EnvelopeCipher({ masterKeyBase64: masterKey });
    const vault = new CredentialVault(cipher, new InMemoryVaultStore());

    const id = await vault.store_({ organizationId: "org1", ref: "google", secret: "tok1" });
    expect(await vault.reveal(id, "org1")).toBe("tok1");

    // cross-tenant read is denied
    expect(await vault.reveal(id, "org2")).toBeUndefined();

    await vault.rotate(id, "org1", "tok2");
    expect(await vault.reveal(id, "org1")).toBe("tok2");

    expect(await vault.destroy(id, "org2")).toBe(false);
    expect(await vault.destroy(id, "org1")).toBe(true);
    expect(await vault.reveal(id, "org1")).toBeUndefined();
  });
});

describe("redaction", () => {
  it("redacts sensitive keys", () => {
    const out = redact({ user: "bob", password: "hunter2", nested: { access_token: "abc" } }) as Record<
      string,
      unknown
    >;
    expect(out.user).toBe("bob");
    expect(out.password).toBe("[REDACTED]");
    expect((out.nested as Record<string, unknown>).access_token).toBe("[REDACTED]");
  });

  it("redacts AWS and Cloudflare credential shapes", () => {
    const out = redact({
      note: "ASIA0123456789ABCDEF",
      cf: "cfat_0123456789abcdefTOKEN",
      sessionToken: "session-secret",
      plain: "us-east-1",
    }) as Record<string, unknown>;
    expect(out.note).toBe("[REDACTED]");
    expect(out.cf).toBe("[REDACTED]");
    expect(out.sessionToken).toBe("[REDACTED]");
    expect(out.plain).toBe("us-east-1");
  });

  it("redacts token-shaped values under neutral keys", () => {
    const jwt = "eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl";
    const out = redact({ note: jwt, plain: "just text" }) as Record<string, unknown>;
    expect(out.note).toBe("[REDACTED]");
    expect(out.plain).toBe("just text");
  });

  it("handles circular references", () => {
    const a: Record<string, unknown> = { name: "x" };
    a.self = a;
    const out = createRedactor()(a) as Record<string, unknown>;
    expect(out.self).toBe("[CIRCULAR]");
  });
});

describe("safeEqual", () => {
  it("compares in constant time by value", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
