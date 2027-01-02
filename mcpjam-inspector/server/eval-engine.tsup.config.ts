import { defineConfig, type Options } from "tsup";
import serverConfig from "./tsup.config";

// The eval engine alone (`@mcpjam/inspector/eval-engine`), for the CLI's
// tests and local runs of `mcpjam test` from this checkout. The full server
// build (`tsup.config.ts`) emits it too; this one leaves the rest of
// `dist/server` in place.
const base = serverConfig as Options;

export default defineConfig({
  ...base,
  entry: ["server/eval-engine.ts"],
  clean: false,
  onSuccess: undefined,
});
