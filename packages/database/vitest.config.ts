import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Integration tests talk to a real Postgres; give them room.
    testTimeout: 20000,
    hookTimeout: 20000,
    // DB test files share one database (migrations + TRUNCATE in beforeAll), so
    // run them serially to avoid migration races and cross-file truncation.
    fileParallelism: false,
  },
});
