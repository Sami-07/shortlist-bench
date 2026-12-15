import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests that start an in-process Postgres take 1 to 4 seconds each, too close to the 5 second
  // default on a busy machine.
  test: { testTimeout: 20_000 },
});
