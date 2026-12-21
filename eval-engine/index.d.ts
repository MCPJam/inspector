/**
 * `@mcpjam/eval-engine`: the MCPJam app's eval engine, which `mcpjam test`
 * and the Python SDK run each case of a suite file on. Its contract types
 * live in `@mcpjam/sdk`, which every caller already builds on.
 */
import type {
  SuiteFileCaseEngine,
  SuiteFileLocalHarnessCheck,
} from "@mcpjam/sdk";

/** Matches `SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION` in a compatible SDK. */
export declare const EVAL_ENGINE_CONTRACT_VERSION: number;
export declare const runSuiteFileCase: SuiteFileCaseEngine;
/** Whether a client's real agent can run on this machine for this person. */
export declare const checkLocalHarness: (args: {
  harness: string;
  projectId: string;
  subject: string;
  email?: string;
}) => Promise<SuiteFileLocalHarnessCheck>;
