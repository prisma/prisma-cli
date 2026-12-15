import { defineConfig } from "vitest/config";

const WINDOWS = process.platform === "win32";

export default defineConfig({
  test: {
    environment: "node",
    // Windows CI runs sometimes go several times slower across the board,
    // and a fast test or its cleanup then runs past vitest's default limits.
    testTimeout: WINDOWS ? 30_000 : 5_000,
    hookTimeout: WINDOWS ? 30_000 : 10_000,
    // Suite-wide telemetry guard, mirroring the reference repo's
    // repo-wide setting: any test that reaches production wiring
    // reading the real `process.env` (the bin's main(), which hands
    // it to the engine as runtime.env) resolves gating disabled
    // instead of printing a first-run notice, minting into the
    // developer's real user config, or forking the sender toward the
    // real endpoint. Pinned by telemetry-reporting.test.ts. Tests
    // that exercise the enabled path pass an explicit env object,
    // which this does not touch.
    env: {
      PRISMA_DISABLE_TELEMETRY: "1",
    },
    // Fails a full run when a result command's printed result is never
    // validated by printedResult.
    reporters: ["default", "./tests/helpers/printed-result-coverage.ts"],
    globalSetup: ["./tests/helpers/closed-result-schemas.setup.ts"],
  },
});
