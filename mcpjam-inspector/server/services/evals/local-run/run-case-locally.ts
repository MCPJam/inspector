/**
 * One suite-file case, run on this machine by the app's own eval runner.
 *
 * This is the engine `mcpjam test` runs (`@mcpjam/inspector/eval-engine`).
 * It calls `runEvalSuiteWithAiSdk`, the function the app runs a suite with,
 * so the case is read, driven, graded and judged per iteration exactly as in
 * the app. What differs is around it:
 *
 *   - the run lives in memory (`local-run.ts`), so nothing is uploaded;
 *   - the caller builds the model (its own key, or its MCPJam lease), so the
 *     runner resolves no credentials;
 *   - the Convex client and bearer refuse every use, so a path that would
 *     still reach the backend fails loudly instead of sending a write.
 */

import { randomUUID } from "node:crypto";
import type {
  SuiteFileCaseEngine,
  SuiteFileCaseEngineIteration,
} from "@mcpjam/sdk";
import {
  platformExecutionBudgetCeilings,
  platformExecutionBudgetDefaults,
  resolveExecutionBudgets,
  type ResolvedExecutionBudgets,
} from "@mcpjam/sdk/contract";
import {
  extractHostExecutionPolicy,
  resolveOpenAiCompatForHostConfig,
} from "@mcpjam/sdk/host-config/internal";
import { DIRECT_TURN_MAX_STEPS } from "../../../utils/direct-chat-turn.js";
import { runEvalSuiteWithAiSdk } from "../../evals-runner.js";
import { harnessOfHostConfig } from "../harness-admission.js";
import { createLocalRun, type LocalIterationRow } from "./local-run.js";
import { NO_BACKEND_BEARER, noBackendConvexClient } from "./no-backend.js";
import { evalTestCaseFromSuiteFileCase } from "./suite-file-case.js";

function localBudgets(iterationTimeoutMs?: number): ResolvedExecutionBudgets {
  const resolution = resolveExecutionBudgets({
    ...(iterationTimeoutMs !== undefined
      ? { authored: { iterationTimeoutMs } }
      : {}),
    defaults: platformExecutionBudgetDefaults("evals"),
    ceilings: platformExecutionBudgetCeilings("evals"),
  });
  if (!resolution.ok) {
    throw new Error(
      `The iteration timeout is above what the app allows: ${resolution.violations
        .map((violation) => `${violation.field} ${violation.value} ms > ${violation.ceiling} ms`)
        .join("; ")}`,
    );
  }
  return resolution.resolved;
}

function engineIteration(
  row: LocalIterationRow,
  runError: string | undefined,
  stopped: boolean,
): SuiteFileCaseEngineIteration {
  const durationMs =
    row.startedAt !== undefined && row.endedAt !== undefined
      ? Math.max(0, row.endedAt - row.startedAt)
      : 0;
  const finish = row.finish;
  if (finish) {
    return {
      iterationNumber: row.iterationNumber,
      status: finish.status,
      passed: finish.passed,
      ...(finish.error ? { error: finish.error } : {}),
      toolCalls: finish.toolsCalled.map((call) => ({
        toolName: call.toolName,
        arguments: call.arguments ?? {},
      })),
      usage: {
        inputTokens: finish.usage.inputTokens ?? 0,
        outputTokens: finish.usage.outputTokens ?? 0,
        totalTokens: finish.usage.totalTokens ?? 0,
      },
      ...(finish.metadata ? { metadata: finish.metadata } : {}),
      durationMs,
    };
  }
  const update = row.update;
  const error =
    typeof update?.error === "string" ? update.error : (runError ?? undefined);
  const metadata =
    update?.metadata && typeof update.metadata === "object"
      ? (update.metadata as Record<string, unknown>)
      : undefined;
  return {
    iterationNumber: row.iterationNumber,
    status: update
      ? row.status
      : stopped
        ? "cancelled"
        : runError !== undefined
          ? "setup_failed"
          : "pending",
    passed: false,
    ...(error !== undefined ? { error } : {}),
    toolCalls: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    ...(metadata ? { metadata } : {}),
    durationMs,
  };
}

export const runSuiteFileCaseLocally: SuiteFileCaseEngine = async (input) => {
  const runId = `local-${randomUUID()}`;
  const suiteId = "local-suite-file";
  const evalCase = evalTestCaseFromSuiteFileCase(input.testCase, input.model);
  const { beforeIteration } = input;
  const local = createLocalRun({
    runId,
    suiteId,
    cases: [
      {
        testCaseId: input.testCase.id,
        iterations: input.testCase.iterations,
        snapshot: {
          title: evalCase.title,
          query: evalCase.query,
          model: evalCase.model,
          provider: evalCase.provider,
        },
      },
    ],
    ...(input.signal ? { signal: input.signal } : {}),
    ...(beforeIteration
      ? {
          beforeIteration: ({ iterationNumber }) =>
            beforeIteration(iterationNumber),
        }
      : {}),
  });
  const hostConfig = input.hostConfig ?? null;
  const budgets = localBudgets(input.iterationTimeoutMs);
  let runError: string | undefined;
  try {
    await runEvalSuiteWithAiSdk({
      suiteId,
      runId,
      // A suite file is always graded on the v2 verdict policy, as a hosted
      // file-owned suite is.
      gradingMode: "enforce",
      executionBudgets: budgets,
      config: {
        tests: [evalCase],
        environment: { servers: [...input.serverIds] },
      },
      convexClient: noBackendConvexClient(),
      runBackend: local.runBackend,
      convexHttpUrl: "",
      convexAuthToken: NO_BACKEND_BEARER,
      mcpClientManager: input.manager,
      recorder: local.recorder,
      createModel: () => input.createModel(),
      ...(input.iterationConcurrency
        ? { iterationConcurrency: input.iterationConcurrency }
        : {}),
      suiteHostConfig: hostConfig,
      hostExecutionPolicy: extractHostExecutionPolicy(hostConfig),
      suiteInjectOpenAiCompat: resolveOpenAiCompatForHostConfig(hostConfig),
      // A client harness named by the host runs on this machine or not at all.
      harnessRuntimeVenue: harnessOfHostConfig(hostConfig) ? "local" : "hosted",
      ...(input.toolPolicy ? { toolPolicy: input.toolPolicy } : {}),
    });
  } catch (error) {
    runError = error instanceof Error ? error.message : String(error);
  }
  const stopped = input.signal?.aborted === true;
  return {
    iterations: local
      .iterations()
      .map((row) => engineIteration(row, runError, stopped)),
    limits: {
      maxStepsPerTurn: DIRECT_TURN_MAX_STEPS,
      iterationTimeoutMs: budgets.unitTimeoutMs,
    },
  };
};
