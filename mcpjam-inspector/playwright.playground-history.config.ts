import { defineConfig } from "@playwright/test";

// Runs the Playground regression cases against an already built client, so the
// same cases can judge a release that had the failures and one that fixed them.
// PLAYGROUND_BUILD_DIR holds `client` (local) and `visual-hosted` (hosted), as
// `node scripts/visual/build.mjs` writes them. Never retries: only the first
// attempt counts.
const build = process.env.PLAYGROUND_BUILD_DIR ?? "dist";
const preview = (folder: string, port: number) => ({
  command: `node node_modules/vite/bin/vite.js preview --config client/vite.config.ts --outDir ${JSON.stringify(`${build}/${folder}`)} --host 127.0.0.1 --port ${port} --strictPort`,
  url: `http://127.0.0.1:${port}`,
  reuseExistingServer: false,
  env: { MCPJAM_RESOLVED_RUNTIME: "1" },
});

export default defineConfig({
  testDir: "./e2e/playground-history",
  outputDir: process.env.PLAYGROUND_RESULTS_DIR ?? ".playwright/playground-history",
  fullyParallel: true,
  workers: Number(process.env.PLAYGROUND_WORKERS ?? 4),
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 50_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["./e2e/playground-history/matrix-reporter.ts"]],
  use: {
    browserName: "chromium",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    serviceWorkers: "block",
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    timezoneId: "UTC",
    trace: "on",
    reducedMotion: "reduce",
    launchOptions: {
      executablePath: process.env.PLAYGROUND_CHROMIUM || undefined,
    },
  },
  webServer: [preview("client", 6289), preview("visual-hosted", 6290)],
});
