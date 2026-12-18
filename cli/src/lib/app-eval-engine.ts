/**
 * The engine `mcpjam test` runs each case on: the MCPJam app's own eval
 * engine, `@mcpjam/inspector/eval-engine`. The same code grades a suite in
 * the app, so a suite file gets the same per-turn grading, step and time
 * limits and verdicts here as there. Nothing it records is uploaded.
 */

import type { SuiteFileCaseEngine } from "@mcpjam/sdk";
import { LOCAL_TEST_EXIT } from "./local-test-exit-code.js";
import { cliError } from "./output.js";

/** The engine contract this CLI speaks (`EVAL_ENGINE_CONTRACT_VERSION`). */
const ENGINE_CONTRACT_VERSION = 1;

export async function loadAppEvalEngine(options: {
  /** `--iteration-timeout`; absent: the app's own limit. */
  iterationTimeoutMs?: number;
}): Promise<SuiteFileCaseEngine> {
  let engine: typeof import("@mcpjam/inspector/eval-engine");
  try {
    engine = await import("@mcpjam/inspector/eval-engine");
  } catch (error) {
    throw cliError(
      "EVAL_ENGINE_UNAVAILABLE",
      `Couldn't load MCPJam's eval engine (@mcpjam/inspector), which mcpjam test runs suites on: ${
        error instanceof Error ? error.message : String(error)
      }. Reinstall @mcpjam/cli, then run the suite again.`,
      LOCAL_TEST_EXIT.setup
    );
  }
  if (engine.EVAL_ENGINE_CONTRACT_VERSION !== ENGINE_CONTRACT_VERSION) {
    throw cliError(
      "EVAL_ENGINE_MISMATCH",
      `The installed @mcpjam/inspector speaks eval engine contract ${engine.EVAL_ENGINE_CONTRACT_VERSION}, and this mcpjam speaks ${ENGINE_CONTRACT_VERSION}. Reinstall @mcpjam/cli so the two match, then run the suite again.`,
      LOCAL_TEST_EXIT.setup
    );
  }
  const { iterationTimeoutMs } = options;
  return (input) =>
    engine.runSuiteFileCase(
      iterationTimeoutMs !== undefined ? { ...input, iterationTimeoutMs } : input
    );
}
