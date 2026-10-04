import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAppJwt } from "./jwt.js";

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part.replace(/-/gu, "+").replace(/_/gu, "/"), "base64").toString("utf8"));
}

describe("createAppJwt", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  it("produces a verifiable RS256 JWT with the correct claims", () => {
    const now = 1_700_000_000_000;
    const jwt = createAppJwt({ appId: "123456", privateKeyPem, now: () => now });
    const [h, p, s] = jwt.split(".");
    expect(decode(h!)).toEqual({ alg: "RS256", typ: "JWT" });
    const payload = decode(p!);
    expect(payload.iss).toBe("123456");
    // iat backdated 60s; exp capped within 10 minutes.
    expect(payload.iat).toBe(Math.floor(now / 1000) - 60);
    expect((payload.exp as number) - (payload.iat as number)).toBeLessThanOrEqual(600 + 60);

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${h}.${p}`);
    verifier.end();
    const sig = Buffer.from(s!.replace(/-/gu, "+").replace(/_/gu, "/"), "base64");
    expect(verifier.verify(publicKey, sig)).toBe(true);
  });

  it("caps lifetime at 10 minutes", () => {
    const now = 1_700_000_000_000;
    const jwt = createAppJwt({ appId: "1", privateKeyPem, expiresInSeconds: 99999, now: () => now });
    const payload = decode(jwt.split(".")[1]!);
    expect((payload.exp as number) - Math.floor(now / 1000)).toBeLessThanOrEqual(600);
  });
});
