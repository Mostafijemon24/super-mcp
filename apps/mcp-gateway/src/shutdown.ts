import { Errors } from "@super-mcp/core";
import type { EnvironmentName } from "@super-mcp/operations";

export function assertGatewayMayListen(environment: EnvironmentName, authEnabled: boolean): void {
  if ((environment === "staging" || environment === "production") && !authEnabled) {
    throw Errors.validation("A deployed gateway requires an external authorization server");
  }
}

export function attachProcessShutdown(
  server: { close(callback: () => void): void },
  emitter: { on(event: "SIGTERM" | "SIGINT", listener: () => void): void },
  exit: (code: number) => void,
): void {
  let closing = false;
  const stop = (): void => {
    if (closing) return;
    closing = true;
    server.close(() => exit(0));
  };
  emitter.on("SIGTERM", stop);
  emitter.on("SIGINT", stop);
}
