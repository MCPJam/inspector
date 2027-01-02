// The CLI build compiles the app's server/eval-engine.ts entry directly.
// Its implementation and consumer share the same SDK contract.
declare module "#eval-engine" {
  import type { SuiteFileCaseEngine } from "@mcpjam/sdk";

  export const EVAL_ENGINE_CONTRACT_VERSION: number;
  export const runSuiteFileCase: SuiteFileCaseEngine;
}
