import { defineConfig } from "vitest/config";

export default defineConfig({
  // Components import with the app's @/ path alias from tsconfig.json.
  resolve: { tsconfigPaths: true },
  // Tests that start an in-process Postgres take 1 to 4 seconds each, and far longer on a machine
  // busy with other work, so neither a test nor a hook fails for being slow before a minute.
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
