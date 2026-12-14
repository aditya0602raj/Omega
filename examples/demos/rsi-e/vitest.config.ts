// Runs examples/demos/rsi-e/demo.test.ts with @omega/core's test setup (pnpm test:demo-rsi-e). packages/core's own
// vitest.config.ts includes only src/**/*.test.ts, so this config names the demo test instead; the script sets --root
// to the repository root.
export default {
  test: {
    include: ["examples/demos/rsi-e/demo.test.ts"],
    // The same setup as @omega/core's tests: the home-write guard fails a test that writes Omega's state under HOME.
    setupFiles: ["packages/core/vitest.setup.ts", "packages/core/vitest.home-guard.ts"]
  }
};
