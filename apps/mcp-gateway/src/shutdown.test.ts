import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { EnvelopeCipher } from "@super-mcp/security";
import { createReadinessProbe } from "./readiness.js";
import { assertGatewayMayListen, attachProcessShutdown } from "./shutdown.js";

describe("gateway production runtime", () => {
  it("refuses a deployed gateway without an authorization server", () => {
    expect(() => assertGatewayMayListen("production", false)).toThrow(/authorization server/);
    expect(() => assertGatewayMayListen("staging", false)).toThrow(/authorization server/);
    expect(() => assertGatewayMayListen("development", false)).not.toThrow();
    expect(() => assertGatewayMayListen("production", true)).not.toThrow();
  });

  it("closes the server on SIGTERM", async () => {
    let closed = false;
    let code = -1;
    const server = { close(callback: () => void) { closed = true; callback(); } };
    const emitter = new EventEmitter();
    attachProcessShutdown(server, emitter, (value) => { code = value; });
    emitter.emit("SIGTERM");
    expect(closed).toBe(true);
    expect(code).toBe(0);
  });

  it("stays unavailable without a database, key, or authorization server", async () => {
    const report = await createReadinessProbe({ authEnabled: false })();
    expect(report.readiness).toBe("unavailable");
  });

  it("is ready when auth, the database, the queue, and the encryption key are present", async () => {
    const key = EnvelopeCipher.generateMasterKey();
    const database = {
      async query(text: string) {
        if (text.includes("to_regclass")) return [{ name: "control_executions" }];
        return [{ ok: 1 }];
      },
      async close() { return undefined; },
    };
    const report = await createReadinessProbe({
      authEnabled: true,
      encryptionKey: key,
      database: database as never,
    })();
    expect(report.readiness).toBe("ready");
    expect(report.state).toBe("HEALTHY");
  });
});
