import path from "node:path";
import { defineConfig } from "vitest/config";

const sdkSource = path.resolve(__dirname, "../../sdk/src");

// The SDK subpaths resolve to source, as in the server project, so a change to
// the mock runtime or the platform operations reaches these fixtures' tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["**/__tests__/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: [
      {
        find: "@mcpjam/sdk/mocks",
        replacement: path.join(sdkSource, "mocks/index.ts"),
      },
      {
        find: "@mcpjam/sdk/widget-runtime",
        replacement: path.join(sdkSource, "widget-runtime/index.ts"),
      },
      {
        find: "@mcpjam/sdk/platform",
        replacement: path.join(sdkSource, "platform/index.ts"),
      },
      {
        find: "@mcpjam/sdk/host-config/internal",
        replacement: path.join(sdkSource, "host-config/internal.ts"),
      },
    ],
  },
});
