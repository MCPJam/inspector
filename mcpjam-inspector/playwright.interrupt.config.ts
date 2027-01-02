import { defineConfig } from "@playwright/test";

/**
 * Interrupted Playground actions on the production build and the real server.
 * Needs no secret: `e2e/interrupt/` stands in for everything behind them.
 * See "The interruption check" in e2e/README.md.
 */
export default defineConfig({
  testDir: "./e2e/interrupt",
  // Not `.spec.ts`: the smoke config runs every spec under `e2e/`.
  testMatch: /\.browser\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  outputDir: "test-results/interrupt",
  use: {
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
    actionTimeout: 15_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? {
          executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
          args: ["--no-sandbox", "--no-zygote"],
        }
      : {},
  },
});
