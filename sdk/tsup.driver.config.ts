import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

/**
 * The Python SDK's driver: the engine as one self-contained ES module that a
 * bundled Node runs with no `node_modules`. It is written outside `dist`, so
 * the npm package never ships it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const { version: SDK_VERSION } = JSON.parse(
  readFileSync(join(here, "package.json"), "utf8")
) as { version: string };

export default defineConfig({
  entry: { driver: "src/driver/main.ts" },
  outDir: "driver-dist",
  format: ["esm"],
  platform: "node",
  target: "node22",
  noExternal: [/.*/],
  // Optional at runtime: `src/sentry.ts` imports it lazily and tolerates its
  // absence, and the wheel doesn't carry it.
  external: ["@sentry/node"],
  // `.mjs`, so Node reads it as ESM with no package.json beside it.
  outExtension: () => ({ js: ".mjs" }),
  splitting: false,
  sourcemap: false,
  // driver-dist/metafile-esm.json lists every bundled module, so the wheel
  // build can credit and license-check the npm packages inside driver.mjs.
  metafile: true,
  clean: true,
  dts: false,
  treeshake: true,
  minify: false,
  loader: { ".md": "text" },
  // Bundled CommonJS dependencies still call `require`.
  banner: {
    js: "import { createRequire as __mcpjamCreateRequire } from 'node:module'; const require = __mcpjamCreateRequire(import.meta.url);",
  },
  define: {
    __MCPJAM_SDK_VERSION__: JSON.stringify(SDK_VERSION),
  },
});
