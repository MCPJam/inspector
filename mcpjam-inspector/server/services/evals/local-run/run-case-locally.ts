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
  MCPClientManager,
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
import { runAsHeadlessLocalHarness } from "../../../utils/harness/local/headless.js";
import { shutdownHeadlessTurnParks } from "../../../utils/harness/local/approval-park.js";
import { logger } from "../../../utils/logger.js";
import {
  registerInputAnswerConnection,
  registerInputAnswerResolver,
} from "../input-answers.js";
import { configuredIterationConcurrency } from "../iteration-pool.js";
import { createLocalRun, type LocalIterationRow } from "./local-run.js";
import { NO_BACKEND_BEARER, noBackendConvexClient } from "./no-backend.js";
import { evalTestCaseFromSuiteFileCase } from "./suite-file-case.js";

function localBudgets(iterationTimeoutMs?: number): ResolvedExecutionBudgets {
  const defaults = platformExecutionBudgetDefaults("evals");
  const resolution = resolveExecutionBudgets({
    ...(iterationTimeoutMs !== undefined
      ? {
          authored: {
            iterationTimeoutMs,
            // The case's budget holds at least one iteration that long.
            runTimeoutMs: Math.max(defaults.runTimeoutMs, iterationTimeoutMs),
          },
        }
      : {}),
    defaults,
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

/**
 * A case with saved replies (`inputAnswers`) runs on connections of its own
 * that answer the servers' questions with them, as in the app
 * (`local-run-manager.ts`). They reach the same servers with the same configs
 * as the caller's manager, on a manager the caller builds (this process is
 * the caller's, not a hosted one); the runner closes them when the case ends.
 */
function answerSavedQuestionsOn(
  base: MCPClientManager,
  createClientManager: () => MCPClientManager,
): void {
  registerInputAnswerConnection(base, async (answers, serverIds) => {
    const manager = createClientManager();
    manager.setElicitationCallback(answers.elicitationCallback);
    registerInputAnswerResolver(manager, answers);
    try {
      for (const serverId of serverIds) {
        const config = base.getServerConfig(serverId);
        if (!config) continue;
        manager.setMrtrInputCollector(serverId, answers.collectorFor(serverId));
        await manager.connectToServer(serverId, config);
      }
      return manager;
    } catch (error) {
      await manager.disconnectAllServers();
      throw error;
    }
  });
}

type RunEnd = {
  /** The run itself failed: its setup, or an error the runner threw. */
  runError?: string;
  stopped: boolean;
  /** Why an iteration was refused before it ran (metering). */
  refusal?: string;
};

function engineIteration(
  row: LocalIterationRow,
  end: RunEnd,
): SuiteFileCaseEngineIteration {
  const durationMs =
    row.startedAt !== undefined && row.endedAt !== undefined
      ? Math.max(0, row.endedAt - row.startedAt)
      : 0;
  const finish = row.finish;
  if (finish) {
    const messages = finish.messages.map((message) => ({
      role: message.role,
      content: message.content,
    }));
    const hasSpans = Array.isArray(finish.spans) && finish.spans.length > 0;
    const hasPrompts =
      Array.isArray(finish.prompts) && finish.prompts.length > 0;
    const hasWidgetSnapshots =
      Array.isArray(finish.widgetSnapshots) &&
      finish.widgetSnapshots.length > 0;
    const trace =
      messages.length > 0 || hasSpans || hasPrompts || hasWidgetSnapshots
        ? {
            messages,
            ...(hasSpans ? { spans: finish.spans } : {}),
            ...(hasPrompts ? { prompts: finish.prompts } : {}),
            ...(hasWidgetSnapshots
              ? { widgetSnapshots: finish.widgetSnapshots }
              : {}),
          }
        : undefined;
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
      ...(trace ? { trace } : {}),
      durationMs,
    };
  }
  const update = row.update;
  // Never started after a refusal: skipped for the same cause, as the app
  // skips the rest of a run that ran out of credits.
  const error =
    typeof update?.error === "string"
      ? update.error
      : (end.refusal ?? end.runError);
  const metadata =
    update?.metadata && typeof update.metadata === "object"
      ? (update.metadata as Record<string, unknown>)
      : undefined;
  return {
    iterationNumber: row.iterationNumber,
    status: update
      ? row.status
      : end.refusal !== undefined
        ? "skipped"
        : end.stopped
          ? "cancelled"
          : end.runError !== undefined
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
  if (input.createClientManager) {
    answerSavedQuestionsOn(input.manager, input.createClientManager);
  }
  // The client's real agent runs on this machine when the caller can carry
  // it (`headless.ts`); the case's project is where its consent was given.
  const localHarness = harnessOfHostConfig(hostConfig) ? input.localHarness : undefined;
  let runError: string | undefined;
  const run = () =>
    runEvalSuiteWithAiSdk({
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
      // Per iteration, so the caller can tell which iteration a refusal hit.
      createModel: (_definition, { iterationNumber }) =>
        input.createModel(iterationNumber),
      ...(input.iterationConcurrency
        ? { iterationConcurrency: input.iterationConcurrency }
        : {}),
      ...(input.signal ? { abortSignal: input.signal } : {}),
      suiteHostConfig: hostConfig,
      hostExecutionPolicy: extractHostExecutionPolicy(hostConfig),
      suiteInjectOpenAiCompat: resolveOpenAiCompatForHostConfig(hostConfig),
      // A client harness named by the host runs on this machine or not at all.
      harnessRuntimeVenue: harnessOfHostConfig(hostConfig) ? "local" : "hosted",
      ...(localHarness ? { orgModelConfigTarget: { projectId: localHarness.projectId } } : {}),
      ...(input.toolPolicy ? { toolPolicy: input.toolPolicy } : {}),
    });
  try {
    if (localHarness) {
      await runAsHeadlessLocalHarness(localHarness, async () => {
        try {
          await run();
        } finally {
          await shutdownHeadlessTurnParks().catch((error: unknown) =>
            logger.warn("[eval-engine] kept local runtimes did not stop", {
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      });
    } else {
      await run();
    }
  } catch (error) {
    runError = error instanceof Error ? error.message : String(error);
  }
  const end: RunEnd = {
    ...(runError !== undefined ? { runError } : {}),
    stopped: input.signal?.aborted === true,
    ...(local.refusal() !== undefined ? { refusal: local.refusal() } : {}),
  };
  return {
    iterations: local.iterations().map((row) => engineIteration(row, end)),
    limits: {
      maxStepsPerTurn: DIRECT_TURN_MAX_STEPS,
      iterationTimeoutMs: budgets.unitTimeoutMs,
      // The runner's own cap (`MCPJAM_EVAL_ITERATION_CONCURRENCY`, at most 8).
      iterationConcurrency: configuredIterationConcurrency({
        MCPJAM_EVAL_ITERATION_CONCURRENCY: String(input.iterationConcurrency ?? 1),
      }),
    },
  };
};
