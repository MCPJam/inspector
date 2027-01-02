/**
 * `@mcpjam/inspector/eval-engine`: the MCPJam app's eval engine, which
 * `mcpjam test` runs each case on. The package ships no declarations for
 * this entry; its contract types live in the SDK, which both sides build on
 * (`mcpjam-inspector/server/eval-engine.ts` implements them).
 */
declare module "@mcpjam/inspector/eval-engine" {
  import type { SuiteFileCaseEngine } from "@mcpjam/sdk";

  export const EVAL_ENGINE_CONTRACT_VERSION: number;
  export const runSuiteFileCase: SuiteFileCaseEngine;
}
