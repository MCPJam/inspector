import { defineConfig } from "tsup";
import { options } from "./tsup.config";

/**
 * The SDK's JavaScript without its declaration files, for CI jobs that only
 * run code against `dist` (Inspector Tests). Declarations are most of the full
 * build's time: about 44 of 47 s.
 */
export default defineConfig({ ...options, dts: false });
