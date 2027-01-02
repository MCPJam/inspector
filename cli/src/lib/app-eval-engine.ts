import {
  SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION,
  type SuiteFileCaseEngine,
} from "@mcpjam/sdk";
import { LOCAL_TEST_EXIT } from "./local-test-exit-code.js";
import { cliError } from "./output.js";

type EngineModule = Partial<typeof import("#eval-engine")>;

// Load only for local suites. A damaged install must fail before executing
// a case, never fall through to the SDK's default runner.
export async function loadAppEvalEngine(
  load: () => Promise<EngineModule> = () => import("#eval-engine")
): Promise<SuiteFileCaseEngine> {
  let engine: EngineModule;
  try {
    engine = await load();
    if (typeof engine.runSuiteFileCase !== "function") {
      throw new Error("Missing runSuiteFileCase export.");
    }
  } catch (error) {
    throw cliError(
      "EVAL_ENGINE_UNAVAILABLE",
      `Couldn't load the bundled eval engine: ${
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
      `The bundled eval engine speaks contract ${engine.EVAL_ENGINE_CONTRACT_VERSION}, and this CLI speaks ${SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION}. Reinstall @mcpjam/cli, then run the suite again.`,
      LOCAL_TEST_EXIT.setup
    );
  }
  return engine.runSuiteFileCase;
}
