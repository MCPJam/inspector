/**
 * `@mcpjam/inspector/eval-engine`: the app's eval engine, for a process that
 * runs evals on this machine without an Inspector server (`mcpjam test`).
 *
 * A separate build entry, like `harness-install-cli.ts`: importing
 * `server/index.ts` starts a listening server, and this must not.
 */

import type { SuiteFileCaseEngine } from "@mcpjam/sdk";
import { runSuiteFileCaseLocally } from "./services/evals/local-run/run-case-locally.js";
import { silenceLoggerForEmbeddedUse } from "./utils/logger.js";

// The CLI owns the terminal: the engine's diagnostics never print there, and
// no Sentry or Axiom event leaves its process.
silenceLoggerForEmbeddedUse();

/** Bumped when the engine's contract with its callers changes. */
export const EVAL_ENGINE_CONTRACT_VERSION = 1;

export const runSuiteFileCase: SuiteFileCaseEngine = runSuiteFileCaseLocally;
