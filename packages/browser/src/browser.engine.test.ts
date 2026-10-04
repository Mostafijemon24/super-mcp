import http from "node:http";
import { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "@super-mcp/authorization";
import { BrowserService } from "./service.js";
import { PlaywrightBrowserRuntime } from "./playwright-runtime.js";

const principal: Principal = {
  userId: "99999999-9999-9999-9999-999999999999",
  organizationId: "11111111-1111-1111-1111-111111111111",
  role: "MANAGER",
};

describe("chromium engine smoke", () => {
  const runtime = new PlaywrightBrowserRuntime();
  const service = new BrowserService({ runtime });

  afterAll(async () => {
    await service.shutdown();
  });

  it("opens a local fixture in an ephemeral context and closes it", async () => {
    const server = http.createServer((request, response) => {
      if (request.url === "/clicked") {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>clicked</title><p>clicked fixture</p>");
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        "<!doctype html><title>fixture</title><p>hello fixture</p><a id='next' href='/clicked'>next</a>",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    try {
      service.registerProfile({
        id: "fixture",
        allowedOrigins: [origin],
        allowHttp: true,
        allowPopups: false,
        internalAllowHosts: ["127.0.0.1"],
      });
      const created = await service.createSession(principal, "fixture");
      const sessionId = String(created.sessionId);
      const page = await service.navigate(principal, { sessionId, url: `${origin}/` });
      expect(page.verified).toBe(true);
      expect(page.text).toContain("hello fixture");
      const moved = await service.click(principal, { sessionId, element: { css: "#next" } }, false);
      expect(moved.text).toContain("clicked fixture");
      const shot = await service.screenshot(principal, { sessionId });
      expect(Number(shot.byteLength)).toBeGreaterThan(32);
      await service.closeSession(principal, sessionId);
      await expect(service.getSession(principal, sessionId)).rejects.toMatchObject({ code: "BROWSER_SESSION_CLOSED" });
      await expect(service.navigate(principal, { sessionId: "missing", url: "https://127.0.0.1/" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  }, 60_000);
});
