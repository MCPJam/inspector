/**
 * `@mcpjam/inspector/eval-engine`: the app's eval engine, for a process that
 * runs evals on this machine without an Inspector server (`mcpjam test`).
 *
 * A separate build entry, like `harness-install-cli.ts`: importing
 * `server/index.ts` starts a listening server, and this must not.
 */

import {
  SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION,
  type SuiteFileCaseEngine,
  type SuiteFileLocalHarnessCheck,
} from "@mcpjam/sdk";
import { checkHeadlessLocalHarness } from "./utils/harness/local/headless-preflight.js";
import { runSuiteFileCaseLocally } from "./services/evals/local-run/run-case-locally.js";
import { silenceLoggerForEmbeddedUse } from "./utils/logger.js";

// The CLI owns the terminal: the engine's diagnostics never print there, and
// no Sentry or Axiom event leaves its process.
silenceLoggerForEmbeddedUse();

/**
 * The engine contract this build speaks: the SDK's, bundled in at build time,
 * so a caller on another SDK version can tell (`mcpjam test` checks it).
 */
export const EVAL_ENGINE_CONTRACT_VERSION: number =
  SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION;

export const runSuiteFileCase: SuiteFileCaseEngine = runSuiteFileCaseLocally;

/**
 * Whether a client's real agent can run on this machine for this member and
 * project, asked before a run starts. Its presence says this engine runs
 * them (`SuiteFileCaseEngineInput.localHarness`).
 */
export const checkLocalHarness: (args: {
  harness: string;
  projectId: string;
  subject: string;
  email?: string;
}) => Promise<SuiteFileLocalHarnessCheck> = checkHeadlessLocalHarness;
