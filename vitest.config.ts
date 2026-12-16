import { defineConfig } from "vitest/config";

export default defineConfig({
  // Components import with the app's @/ path alias from tsconfig.json.
  resolve: { tsconfigPaths: true },
  // Tests that start an in-process Postgres take 1 to 4 seconds each, too close to the 5 second
  // default on a busy machine.
  test: { testTimeout: 20_000 },
});
