/**
 * One planned case, run on a {@link SuiteFileCaseEngine} — the MCPJam app's
 * eval engine, when `mcpjam test` runs a suite file.
 *
 * The engine drives, grades and judges each iteration as the app does. This
 * module turns what it recorded into the report's evidence and the v2
 * aggregator's trial observations, through the adapter the backend reads a
 * hosted iteration row with (`evalV2TrialObservation`). So the case's
 * decision is the one a hosted run of the same iterations would get.
 */

import type { LanguageModel } from "ai";
import type {
  CreateModelOptions,
  createModelFromString,
} from "../model-factory.js";
import type { MCPClientManager } from "../mcp-client-manager/index.js";
import type { EvalSuiteFileToolPolicy } from "../contract/suite-file.js";
import {
  evalV2TrialObservation,
  type EvalTrialObservation,
  type EvalV2IterationEvidence,
} from "../contract/verdict-aggregate.js";
import { projectStageDerivation } from "../contract/stage-derivation.js";
import { scoreResultSchema } from "../contract/schemas.js";
import { toEvaluatorResult } from "../contract/evaluator-derive.js";
import type { EvaluatorResult } from "../contract/evaluator-types.js";
import { STAGE_MEASUREMENTS_METADATA_KEY } from "../contract/stage-measurements.js";
import { DEFAULT_TEMPERATURE_V2 } from "../host-config/defaults.js";
import type { EvalRunContext } from "../eval-run-start.js";
import {
  EvalBillingError,
  payEvalIteration,
} from "../eval-iteration-payment.js";
import type { McpjamModelLeaseScope } from "../mcpjam-model-lease.js";
import type { EvalRunEvents } from "../eval-run-events.js";
import type { EvalResultInput } from "../eval-reporting-types.js";
import { redactTelemetryString } from "../telemetry-redaction.js";
import type {
  SuiteFileLocalHarness,
  SuiteFileCaseEngine,
  SuiteFileCaseEngineIteration,
  SuiteFileCaseEngineResult,
} from "./case-engine.js";
import {
  attributingModelFactory,
  isTerminalRefusal,
  orgPolicyRefusalCode,
  orgPolicyRefusalMessage,
  refusalMessage,
  type ResolvedInferenceCredentials,
} from "./inference.js";
import type { AuthChallengeSignal } from "../mcp-client-manager/auth-challenge.js";
import { reportedChallenge } from "./auth-challenge-observer.js";
import { authRequiredIssueMessage, refusalIssues } from "./case-run-base.js";
import type { PlannedCase } from "./preflight.js";
import { localHarnessFor, type LocalHarnessPlan } from "./local-harness.js";
import type {
  SuiteFileAuthRequired,
  SuiteFileCaseRun,
  SuiteFileIterationEvidence,
  SuiteFileRefusalAttribution,
  SuiteFileRunIssue,
  SuiteFileToolPolicyBlock,
} from "./types.js";

/** Longest execution error kept on a report row. */
const MAX_ERROR_CHARS = 2000;

const LIFECYCLE: ReadonlySet<string> = new Set([
  "pending", "running", "completed", "failed", "setup_failed", "timed_out", "cancelled", "skipped",
]);

export type EngineCaseOutcome = {
  run: SuiteFileCaseRun;
  /** The limits the engine reported running the case under. */
  limits?: SuiteFileCaseEngineResult["limits"];
  observations: EvalTrialObservation[];
  evalResults: EvalResultInput[];
  blocks: SuiteFileToolPolicyBlock[];
  refusals: SuiteFileRefusalAttribution[];
  issues: SuiteFileRunIssue[];
};

export type ExecuteCaseOnEngineArgs = {
  engine: SuiteFileCaseEngine;
  planned: PlannedCase;
  base: Omit<SuiteFileCaseRun, "state" | "iterations" | "evaluationConfigHash" | "scorerIds">;
  manager: MCPClientManager;
  createClientManager: () => MCPClientManager;
  serverIds: readonly string[];
  hostConfig?: Record<string, unknown>;
  toolPolicy?: EvalSuiteFileToolPolicy;
  iterationTimeoutMs?: number;
  iterationConcurrency?: number;
  /** Builds the case's model for an iteration: the caller's factory, refusal attribution included. */
  buildModel: (model: string, options: CreateModelOptions, iterationNumber?: number) => LanguageModel;
  modelOptions: CreateModelOptions;
  signal: AbortSignal;
  /** Meters one iteration before it starts; throws `EvalBillingError` when refused. */
  payIteration?: (iterationNumber: number) => Promise<void>;
  events: EvalRunEvents;
  /** The client's real agent, when it runs on this machine (`local-harness.ts`). */
  localHarness?: SuiteFileLocalHarness;
  /** The refusal the case's model calls hit, if any (from the model factory). */
  refusalFor: () => { kind?: SuiteFileRefusalAttribution; error?: string; orgPolicyCode?: string };
  /** A rate limit or outage an iteration's own model calls hit and never recovered from. */
  transientRefusalFor?: (iterationNumber: number) => SuiteFileRefusalAttribution | undefined;
  onStop: (kind: SuiteFileRefusalAttribution) => void;
};

/** The model id without its provider (and MCPJam) prefix, as the app stores it. */
export function engineModelId(effectiveModel: string, provider: string): string {
  const unrouted = effectiveModel.replace(/^mcpjam\//, "");
  return unrouted.startsWith(`${provider}/`)
    ? unrouted.slice(provider.length + 1)
    : unrouted;
}

function sanitizeError(error: string | undefined): string | undefined {
  if (error === undefined || error.trim() === "") return undefined;
  const redacted = redactTelemetryString(error);
  return redacted.length > MAX_ERROR_CHARS
    ? `${redacted.slice(0, MAX_ERROR_CHARS)}…`
    : redacted;
}

function lifecycleOf(status: string): SuiteFileIterationEvidence["status"] {
  return (LIFECYCLE.has(status) ? status : "failed") as SuiteFileIterationEvidence["status"];
}

function legacyResult(
  iteration: SuiteFileCaseEngineIteration,
  status: EvalV2IterationEvidence["status"]
): EvalV2IterationEvidence["result"] {
  if (status === "completed") return iteration.passed ? "passed" : "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "timed_out") return "timed_out";
  if (status === "pending" || status === "running") return "pending";
  return "failed";
}

type ScoreRow = {
  scorerId: string;
  status: string;
  passed?: boolean;
  rationale?: string;
};

type ScoreSummary = { scores: SuiteFileIterationEvidence["scores"]; hash?: string; scorerIds: string[] };

function scoreRows(metadata: Record<string, unknown> | undefined): ScoreSummary {
  const config = metadata?.evaluationConfig as
    | { hash?: unknown; definitions?: Array<{ scorerId?: unknown; role?: unknown }> }
    | undefined;
  const roles = new Map<string, string>();
  for (const definition of config?.definitions ?? []) {
    if (typeof definition.scorerId === "string" && typeof definition.role === "string") {
      roles.set(definition.scorerId, definition.role);
    }
  }
  const rows = Array.isArray(metadata?.scores)
    ? (metadata.scores as ScoreRow[])
    : [];
  return {
    scores: rows
      .filter((row) => typeof row?.scorerId === "string")
      .map((row) => {
        const role = roles.get(row.scorerId);
        return {
          scorerId: row.scorerId,
          ...(role !== undefined ? { role } : {}),
          status: String(row.status),
          ...(typeof row.passed === "boolean" ? { passed: row.passed } : {}),
          ...(typeof row.rationale === "string"
            ? { reason: redactTelemetryString(row.rationale) }
            : {}),
        };
      }),
    ...(typeof config?.hash === "string" ? { hash: config.hash } : {}),
    scorerIds: [...roles.keys()],
  };
}

/** The calls the app's tool policy gate refused (`metadata.policyBlocks`). */
function policyBlocksOf(caseId: string, iteration: SuiteFileCaseEngineIteration): SuiteFileToolPolicyBlock[] {
  const blocks = iteration.metadata?.policyBlocks;
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block: Record<string, unknown>) =>
    typeof block?.toolName === "string" &&
    typeof block.reason === "string" &&
    typeof block.classification === "string"
      ? [
          {
            caseId,
            iterationNumber: iteration.iterationNumber,
            toolName: block.toolName,
            ...(typeof block.toolCallId === "string"
              ? { toolCallId: block.toolCallId }
              : {}),
            reason: block.reason as SuiteFileToolPolicyBlock["reason"],
            classification:
              block.classification as SuiteFileToolPolicyBlock["classification"],
          },
        ]
      : []
  );
}

/**
 * The first sign-in challenge the app recorded for the iteration's tool calls
 * (`metadata.toolAuthChallenges`, `evals/tool-auth-challenges.ts`).
 */
function authRequiredOf(iteration: SuiteFileCaseEngineIteration): SuiteFileAuthRequired | undefined {
  const records = iteration.metadata?.toolAuthChallenges;
  if (!Array.isArray(records) || records.length === 0) return undefined;
  const first = records[0] as {
    authChallenge?: AuthChallengeSignal;
    toolName?: unknown;
    toolCallId?: unknown;
    serverId?: unknown;
  };
  if (!first?.authChallenge || typeof first.toolName !== "string") {
    return undefined;
  }
  return {
    classification: "authorization_required",
    ...(typeof first.serverId === "string" ? { server: first.serverId } : {}),
    toolName: first.toolName,
    ...(typeof first.toolCallId === "string"
      ? { toolCallId: first.toolCallId }
      : {}),
    challengedCalls: records.length,
    challenge: reportedChallenge(first.authChallenge),
  };
}

/** The stage chain the app wrote atop the row's metadata, shaped as the SDK path reports it. */
function stageOf(
  metadata: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const stage = projectStageDerivation(metadata);
  if (Object.keys(stage).length === 0) return undefined;
  const measurements = metadata?.[STAGE_MEASUREMENTS_METADATA_KEY];
  return measurements !== undefined
    ? { ...stage, [STAGE_MEASUREMENTS_METADATA_KEY]: measurements }
    : stage;
}

/** The app's score rows, as the evaluator results `onEvent` reports. */
function evaluatorResultsOf(metadata: Record<string, unknown> | undefined): EvaluatorResult[] {
  const rows: unknown[] = Array.isArray(metadata?.scores) ? metadata.scores : [];
  return rows.flatMap((row) => {
    const parsed = scoreResultSchema.safeParse(row);
    return parsed.success ? [toEvaluatorResult(parsed.data)] : [];
  });
}

function observe(
  caseId: string,
  iteration: SuiteFileCaseEngineIteration,
  refusal: SuiteFileRefusalAttribution | undefined
): {
  observation: EvalTrialObservation;
  evidence: SuiteFileIterationEvidence;
  hash?: string;
  scorerIds: string[];
} {
  const status = lifecycleOf(iteration.status);
  const observation = evalV2TrialObservation({
    status,
    result: legacyResult(iteration, status),
    ...(iteration.metadata ? { metadata: iteration.metadata } : {}),
  });
  const { scores, hash, scorerIds } = scoreRows(iteration.metadata);
  const error = sanitizeError(iteration.error);
  const stage = stageOf(iteration.metadata);
  const authRequired = authRequiredOf(iteration);
  const evidence: SuiteFileIterationEvidence = {
    iterationNumber: iteration.iterationNumber,
    status,
    ...(observation.taskVerdict !== undefined
      ? { taskVerdict: observation.taskVerdict }
      : {}),
    ...(observation.evaluatorError ? { evaluatorError: true } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(refusal !== undefined && status !== "completed" ? { refusal } : {}),
    toolCalls: iteration.toolCalls.map((call) => ({
      toolName: call.toolName,
      arguments: call.arguments,
    })),
    policyBlocks: policyBlocksOf(caseId, iteration),
    scores,
    ...(stage ? { stage } : {}),
    ...(authRequired ? { authRequired } : {}),
    durationMs: iteration.durationMs,
    tokens: {
      input: iteration.usage.inputTokens,
      output: iteration.usage.outputTokens,
      total: iteration.usage.totalTokens,
    },
  };
  return { observation, evidence, ...(hash ? { hash } : {}), scorerIds };
}

function terminalStatusForUpload(
  status: SuiteFileIterationEvidence["status"]
): NonNullable<EvalResultInput["status"]> {
  if (status === "pending" || status === "running") return "skipped";
  return status;
}

function engineIterationToEvalResult(args: {
  planned: PlannedCase;
  iteration: SuiteFileCaseEngineIteration;
  evidence: SuiteFileIterationEvidence;
}): EvalResultInput {
  const { planned, iteration, evidence } = args;
  const firstPrompt = planned.testCase.steps.find(
    (step) => step.kind === "prompt"
  )?.prompt;
  const status = terminalStatusForUpload(evidence.status);
  return {
    caseId: planned.testCase.id,
    caseTitle: planned.testCase.title,
    ...(planned.testCase.intent !== undefined
      ? { intent: planned.testCase.intent }
      : {}),
    ...(firstPrompt !== undefined ? { query: firstPrompt } : {}),
    passed: status === "completed" ? iteration.passed : false,
    status,
    ...(iteration.durationMs > 0 ? { durationMs: iteration.durationMs } : {}),
    provider: planned.model.provider,
    model: planned.model.canonicalModel ?? planned.model.effectiveModel,
    ...(planned.expectedToolCalls
      ? { expectedToolCalls: planned.expectedToolCalls }
      : {}),
    actualToolCalls: iteration.toolCalls,
    tokens: {
      input: iteration.usage.inputTokens,
      output: iteration.usage.outputTokens,
      total: iteration.usage.totalTokens,
    },
    ...(evidence.error !== undefined ? { error: evidence.error } : {}),
    ...(iteration.trace !== undefined ? { trace: iteration.trace } : {}),
    ...(planned.testCase.isNegativeTest ? { isNegativeTest: true } : {}),
    metadata: {
      ...(iteration.metadata ?? {}),
      iterationNumber: iteration.iterationNumber,
    },
  };
}

export async function executeCaseOnEngine(
  args: ExecuteCaseOnEngineArgs
): Promise<EngineCaseOutcome> {
  const { planned } = args;
  const caseId = planned.testCase.id;
  const total = planned.testCase.iterations;
  const issues: SuiteFileRunIssue[] = [];
  let billingRefusal: string | undefined;
  const started = new Set<number>();
  const result = await args
    .engine({
      testCase: planned.testCase,
      model: {
        id: engineModelId(planned.model.effectiveModel, planned.model.provider),
        provider: planned.model.provider,
      },
      createModel: (iterationNumber) =>
        args.buildModel(planned.model.effectiveModel, args.modelOptions, iterationNumber),
      manager: args.manager,
      createClientManager: args.createClientManager,
      serverIds: args.serverIds,
      ...(args.hostConfig ? { hostConfig: args.hostConfig } : {}),
      ...(args.toolPolicy ? { toolPolicy: args.toolPolicy } : {}),
      ...(args.iterationTimeoutMs !== undefined ? { iterationTimeoutMs: args.iterationTimeoutMs } : {}),
      ...(args.iterationConcurrency !== undefined ? { iterationConcurrency: args.iterationConcurrency } : {}),
      signal: args.signal,
      ...(args.localHarness ? { localHarness: args.localHarness } : {}),
      beforeIteration: async (iterationNumber) => {
        try {
          await args.payIteration?.(iterationNumber);
        } catch (error) {
          if (error instanceof EvalBillingError) {
            billingRefusal ??= error.message;
            args.onStop("billing");
          }
          throw error;
        }
        started.add(iterationNumber);
        args.events.emit({ type: "iterationStart", caseId, iterationNumber });
      },
    })
    .catch((error: unknown) => {
      issues.push({
        code: "INTERNAL_ERROR",
        phase: "execution",
        category: "internal",
        message: `The case could not be executed: ${error instanceof Error ? error.message : String(error)}`,
        caseId,
      });
      const nothingRan: SuiteFileCaseEngineResult = { iterations: [] };
      return nothingRan;
    });

  const refusal = args.refusalFor();
  const observations: EvalTrialObservation[] = [];
  const evalResults: EvalResultInput[] = [];
  const evidence: SuiteFileIterationEvidence[] = [];
  const labels: SuiteFileRefusalAttribution[] = [];
  let hash: string | undefined;
  const scorerIds = new Set<string>();
  for (let index = 0; index < total; index += 1) {
    const iterationNumber = index + 1;
    const recorded = result.iterations.find(
      (iteration) => iteration.iterationNumber === iterationNumber
    );
    const iteration: SuiteFileCaseEngineIteration = recorded ?? {
      iterationNumber,
      status: billingRefusal !== undefined ? "skipped" : "failed",
      passed: false,
      error: billingRefusal ?? "the case could not be executed",
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 0,
    };
    // The refusal stopped the iterations it cancelled, and names the cause of
    // a failure that has none; an iteration that failed on its own keeps its
    // own error. Never a server failure.
    const withRefusal =
      refusal.error !== undefined && iteration.status !== "completed"
        ? {
            ...iteration,
            status: iteration.status === "cancelled" ? "failed" : iteration.status,
            error:
              iteration.status === "cancelled" || iteration.error === undefined
                ? refusal.error
                : iteration.error,
          }
        : iteration;
    const label = refusal.kind ?? args.transientRefusalFor?.(iterationNumber);
    if (label !== undefined && iteration.status !== "completed") labels.push(label);
    const observed = observe(caseId, withRefusal, label);
    // As the SDK's own case path reports each iteration (`eval-test-events.ts`):
    // the engine's own status, though the report names a refusal as the cause.
    const status = lifecycleOf(iteration.status);
    const { error } = observed.evidence;
    args.events.emit(
      started.has(iterationNumber)
        ? {
            type: "iterationFinish",
            caseId,
            iterationNumber,
            status,
            passed: withRefusal.passed && status !== "cancelled",
            evaluatorResults: evaluatorResultsOf(withRefusal.metadata),
            ...(error ? { error } : {}),
            completed: index + 1,
            total,
          }
        : { type: "iterationNotStarted", caseId, completed: index + 1, total }
    );
    observations.push(observed.observation);
    evalResults.push(
      engineIterationToEvalResult({
        planned,
        iteration: withRefusal,
        evidence: observed.evidence,
      })
    );
    evidence.push(observed.evidence);
    hash ??= observed.hash;
    for (const id of observed.scorerIds) scorerIds.add(id);
  }

  // One line per challenged server, as the SDK's own case path reports it.
  const challenged = new Map<string, { first: SuiteFileAuthRequired; iterations: number[] }>();
  for (const entry of evidence) {
    if (!entry.authRequired) continue;
    const key = entry.authRequired.server ?? "";
    const seen = challenged.get(key);
    if (seen) seen.iterations.push(entry.iterationNumber);
    else challenged.set(key, { first: entry.authRequired, iterations: [entry.iterationNumber] });
  }
  for (const { first, iterations } of challenged.values()) {
    issues.push({
      code: "AUTHORIZATION_REQUIRED",
      phase: "execution",
      category: "authorization",
      message: authRequiredIssueMessage(first, iterations.length, total),
      caseId,
      ...(iterations.length === 1 ? { iterationNumber: iterations[0] } : {}),
    });
  }
  if (billingRefusal !== undefined) {
    issues.push({
      code: "BILLING_REFUSED",
      phase: "execution",
      category: "billing",
      message: `The case could not be executed: MCPJam did not meter an iteration for ${planned.model.effectiveModel} (${billingRefusal}); the remaining work was not started.`,
      caseId,
    });
  }
  // A model refusal raises the issue the SDK's own case path raises; the
  // metering refusal above already did for billing.
  if (refusal.kind !== undefined && !(refusal.kind === "billing" && billingRefusal !== undefined)) {
    issues.push(...refusalIssues([refusal.kind], planned.model, refusal.orgPolicyCode, caseId));
  }
  const state = evidence.some((entry) => ["cancelled", "skipped", "pending"].includes(entry.status))
    ? "interrupted"
    : "completed";
  const snapshot = planned.test.getEvaluationConfigSnapshot();
  const run: SuiteFileCaseRun = {
    ...args.base,
    evaluationConfigHash: hash ?? snapshot.hash,
    scorerIds: scorerIds.size
      ? [...scorerIds]
      : snapshot.definitions.map((definition) => definition.scorerId),
    state,
    iterations: evidence,
  };
  args.events.emit({ type: "caseFinish", caseId, state });
  return {
    run,
    ...(result.limits ? { limits: result.limits } : {}),
    observations,
    evalResults,
    blocks: evidence.flatMap((entry) => entry.policyBlocks),
    refusals: labels,
    issues,
  };
}

/** What `executeCase` hands the app's engine path. */
export type AppEngineCaseArgs = {
  engine: SuiteFileCaseEngine;
  plan: LocalHarnessPlan;
  planned: PlannedCase;
  base: ExecuteCaseOnEngineArgs["base"];
  credentials: ResolvedInferenceCredentials;
  leaseScope: McpjamModelLeaseScope | undefined;
  providerBaseUrls: CreateModelOptions["baseUrls"] | undefined;
  runContext: EvalRunContext;
  manager: MCPClientManager;
  createClientManager: () => MCPClientManager;
  buildBaseModel: (
    model: string,
    options: CreateModelOptions
  ) => ReturnType<typeof createModelFromString>;
  caseController: AbortController;
  /** The caller's own iteration timeout (`RunSuiteFileOptions`), if it set one. */
  iterationTimeoutMs?: number;
  events: EvalRunEvents;
  onStop: (kind: SuiteFileRefusalAttribution) => void;
};

/** A file suite's client in the app when it names none: the project default client's seed. */
export const APP_DEFAULT_CLIENT: Readonly<Record<string, unknown>> = {
  hostStyle: "claude",
  temperature: DEFAULT_TEMPERATURE_V2,
};

/**
 * The client config the engine runs the case under: the emulated template,
 * the project's client (the file's, else its default), or the default
 * client's seed when neither could be read, then the file's own defaults, as
 * a hosted file suite stores them. `--host` never starts the real client, so
 * a template's runtime (`harness`, and the `computer` it runs on) is left out.
 */
export function hostConfigFor(plan: LocalHarnessPlan): Record<string, unknown> {
  const { systemPrompt, temperature } = plan.settings;
  const client: Record<string, unknown> = plan.host
    ? { ...plan.host.json }
    : plan.client
      ? { ...plan.client.json }
      : { ...APP_DEFAULT_CLIENT };
  // A real agent runs only for a project client this machine can run it for
  // (`local-harness.ts`); a template's never does.
  if (!plan.localHarness) delete client.harness;
  delete client.computer;
  return {
    ...client,
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  };
}

/** `executeCase` on the app's engine: the same model, metering and stops. */
export async function executeCaseOnAppEngine(
  args: AppEngineCaseArgs
): Promise<EngineCaseOutcome> {
  const { plan, planned } = args;
  const model = planned.model;
  const connection = args.credentials.mcpjam;
  const refusal: { kind?: SuiteFileRefusalAttribution; error?: string; orgPolicyCode?: string } = {};
  // An iteration's rate limits and outages, as the SDK's own path keeps them
  // (`run-suite-file.ts`): only for the iteration the engine named, and gone
  // once a retry of its calls recovers.
  const transient = new Map<number, SuiteFileRefusalAttribution[]>();
  const buildModel = (
    name: string,
    options: CreateModelOptions,
    iterationNumber?: number
  ) => attributingModelFactory(
    args.buildBaseModel,
    model.rail,
    (kind, error) => {
      if (!isTerminalRefusal(kind)) {
        if (iterationNumber !== undefined) {
          transient.set(iterationNumber, [...(transient.get(iterationNumber) ?? []), kind]);
        }
        return;
      }
      refusal.kind ??= kind;
      if (kind === "orgPolicy") refusal.orgPolicyCode ??= orgPolicyRefusalCode(error);
      refusal.error ??=
        kind === "orgPolicy"
          ? `${orgPolicyRefusalMessage(model.effectiveModel, refusal.orgPolicyCode)} (${refusalMessage(error)})`
          : refusalMessage(error);
      args.onStop(kind);
      args.caseController.abort(new Error(`stopped: ${refusal.error}`));
    },
    () => {
      if (iterationNumber !== undefined) transient.delete(iterationNumber);
    }
  )(name, options);
  const prompts = planned.testCase.steps.filter(
    (step) => step.kind === "prompt"
  );
  return executeCaseOnEngine({
    engine: args.engine,
    planned,
    base: args.base,
    manager: args.manager,
    createClientManager: args.createClientManager,
    serverIds: plan.targetServers,
    hostConfig: hostConfigFor(plan),
    ...(plan.toolPolicy ? { toolPolicy: plan.toolPolicy } : {}),
    // The app's own iteration limit applies unless the caller set one.
    ...(args.iterationTimeoutMs !== undefined ? { iterationTimeoutMs: args.iterationTimeoutMs } : {}),
    iterationConcurrency: plan.settings.concurrency,
    buildModel,
    modelOptions: {
      apiKey:
        model.rail === "byok"
          ? (args.credentials.providerKeys[model.provider] ?? "")
          : "",
      ...(model.rail === "mcpjam" && args.leaseScope && connection
        ? {
            mcpjamLeaseScope: args.leaseScope,
            mcpjamProject: connection.projectId,
          }
        : {}),
      baseUrls: {
        ...(args.providerBaseUrls ?? {}),
        ...(connection ? { mcpjam: connection.baseUrl } : {}),
      },
    },
    signal: args.caseController.signal,
    payIteration: async () => {
      await payEvalIteration(
        args.runContext,
        {
          iterationKey: crypto.randomUUID(),
          caseId: planned.testCase.id,
          billableSteps: Math.max(1, prompts.length),
        },
        args.caseController.signal
      );
    },
    events: args.events,
    ...(() => {
      const localHarness = localHarnessFor(plan, {
        leaseScope: args.leaseScope,
        connection,
        model: model.canonicalModel,
      });
      return localHarness ? { localHarness } : {};
    })(),
    refusalFor: () => refusal,
    transientRefusalFor: (iterationNumber) => transient.get(iterationNumber)?.[0],
    onStop: args.onStop,
  });
}
