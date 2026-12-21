/**
 * The engine a suite file run from Python runs its cases on: the MCPJam
 * app's own eval engine (`@mcpjam/eval-engine`), as `mcpjam test` runs them
 * (`cli/src/lib/app-eval-engine.ts`), so a file gets the app's per-turn
 * grading, step and time limits and verdicts.
 *
 * The wheel can't carry that engine: it needs its dependencies installed.
 * So it's found where the run starts:
 *
 *   - `MCPJAM_EVAL_ENGINE=sdk`: the SDK's own runner, on purpose;
 *   - `MCPJAM_EVAL_ENGINE=<path>`: the engine module at that path, or an error;
 *   - unset: `@mcpjam/eval-engine` installed for the working directory, or
 *     `@mcpjam/inspector`, which carries the same engine; else the SDK's own
 *     runner, with a warning that says how to get the app's.
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION } from "../suite-file-run/case-engine.js";
import type { SuiteFileRunnerRuntime } from "../suite-file-run/run-suite-file.js";

/** Where each package keeps the engine, the engine's own package first. */
const ENGINE_FILES = [
  join("node_modules", "@mcpjam", "eval-engine", "dist", "eval-engine.js"),
  join("node_modules", "@mcpjam", "inspector", "dist", "server", "eval-engine.js"),
];

export const SDK_RUNNER_WARNING =
  "The cases ran on the SDK's own runner, because @mcpjam/eval-engine isn't installed for this directory. " +
  "Install it (npm install --save-dev @mcpjam/eval-engine) to grade them the way the MCPJam app and `mcpjam test` do, " +
  "or set MCPJAM_EVAL_ENGINE=sdk to keep this runner without this warning.";

/** The installed engine, from `dir` up, as Node resolves a package. */
function installedEngine(dir: string): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    const candidate = ENGINE_FILES.map((file) => join(at, file)).find(existsSync);
    if (candidate) return candidate;
    if (dirname(at) === at) return undefined;
  }
}

export type DriverEngine = {
  runtime: Pick<SuiteFileRunnerRuntime, "caseEngine" | "checkLocalHarness">;
  /** Said in the run's warnings when the SDK's own runner ran the cases. */
  warning?: string;
};

export async function loadDriverEvalEngine(
  env: Readonly<Record<string, string | undefined>> = process.env,
  cwd: string = process.cwd()
): Promise<DriverEngine> {
  const chosen = env.MCPJAM_EVAL_ENGINE?.trim();
  if (chosen === "sdk") return { runtime: {} };
  const file = chosen ? resolve(cwd, chosen) : installedEngine(cwd);
  if (!file) return { runtime: {}, warning: SDK_RUNNER_WARNING };
  // A computed specifier, so the driver bundle never inlines the engine.
  const engine = (await import(pathToFileURL(file).href)) as {
    EVAL_ENGINE_CONTRACT_VERSION?: unknown;
    runSuiteFileCase?: SuiteFileRunnerRuntime["caseEngine"];
    checkLocalHarness?: SuiteFileRunnerRuntime["checkLocalHarness"];
  };
  if (
    engine.EVAL_ENGINE_CONTRACT_VERSION !==
      SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION ||
    typeof engine.runSuiteFileCase !== "function"
  ) {
    throw new Error(
      `The eval engine at ${file} speaks contract ${String(engine.EVAL_ENGINE_CONTRACT_VERSION)}, ` +
        `and this mcpjam package speaks ${SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION}. Install versions of the two that match.`
    );
  }
  return {
    runtime: {
      caseEngine: engine.runSuiteFileCase,
      ...(engine.checkLocalHarness
        ? { checkLocalHarness: engine.checkLocalHarness }
        : {}),
    },
  };
}
