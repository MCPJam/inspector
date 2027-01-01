/**
 * The engine `mcpjam test` runs each case on: the MCPJam app's own eval
 * engine, `@mcpjam/inspector/eval-engine`. The same code grades a suite in
 * the app, so a suite file gets the same per-turn grading, step and time
 * limits and verdicts here as there. Nothing it records is uploaded.
 */

import {
  SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION,
  type SuiteFileRunnerRuntime,
} from "@mcpjam/sdk";
import { LOCAL_TEST_EXIT } from "./local-test-exit-code.js";
import { cliError } from "./output.js";

/** The engine, and its check that a client's real agent can run on this machine. */
export type AppEvalEngine = Pick<
  SuiteFileRunnerRuntime,
  "caseEngine" | "checkLocalHarness"
>;

export async function loadAppEvalEngine(): Promise<AppEvalEngine> {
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
  if (
    engine.EVAL_ENGINE_CONTRACT_VERSION !==
    SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION
  ) {
    throw cliError(
      "EVAL_ENGINE_MISMATCH",
      `The installed @mcpjam/inspector speaks eval engine contract ${engine.EVAL_ENGINE_CONTRACT_VERSION}, and this mcpjam speaks ${SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION}. Reinstall @mcpjam/cli so the two match, then run the suite again.`,
      LOCAL_TEST_EXIT.setup
    );
  }
  return {
    caseEngine: engine.runSuiteFileCase,
    // Absent from an engine built before real agents ran locally.
    ...(engine.checkLocalHarness
      ? { checkLocalHarness: engine.checkLocalHarness }
      : {}),
  };
}
