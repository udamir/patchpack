import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // for every test (a long fuzz or property run with FUZZ_RUNS / PROP_RUNS: add --testTimeout=0)
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "index.ts"],
      reporter: ["text", "html", "lcov"],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
})
