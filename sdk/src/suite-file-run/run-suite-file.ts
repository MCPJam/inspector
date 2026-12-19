import { randomUUID } from "node:crypto";
import { assertLocalCodeGradingSupported } from "./code-grading-gate.js";
import { iterationToEvalResult } from "../eval-result-mapping.js";
import type { EvalResultInput } from "../eval-reporting-types.js";
import {
  applyUploadOutcomeToReport,
  uploadLocalEvalRun,
  type LocalEvalRunUploadContext,
} from "./upload.js";
import {
  startEvalRun,
  EvalRunStartError,
  type EvalRunContext,
} from "../eval-run-start.js";
import { EvalBillingError } from "../eval-iteration-payment.js";
/**
 * `runSuiteFile` — execute a suite file locally and decide it with the v2
 * verdict policy.
 *
 * The order is the contract (see `./preflight.ts` for steps 1–3):
 *
 *   4. resolve the credentials the planned rails need, then connect the
 *      target servers under the emulated host's connection profile and
 *      freeze their complete tool catalog and the policy snapshot;
 *   5. pre-mint one platform lease per distinct MCPJam model, in a run-scoped
 *      lease scope bound to the caller's auth context;
 *   6. execute cases sequentially in authored order, each case's iterations
 *      with bounded concurrency, a fresh executor and policy gate per
 *      iteration, and reporting explicitly disabled;
 *   7. aggregate the planned population with the canonical aggregator and
 *      build the validated local report;
 *   8. clean up — disconnect every owned client, release every run-scoped
 *      lease, remove every listener — in `finally`, bounded.
 *
 * No model generation and no `tools/call` happens before every selected case
 * has passed preflight, and nothing is ever uploaded.
 */

import type { ToolSet } from "ai";
import { HostRunner } from "../HostRunner.js";
import type { HostExecutor } from "../HostExecutor.js";
import type { IterationResult } from "../EvalTest.js";
import type { PromptResult } from "../PromptResult.js";
import { MCPClientManager } from "../mcp-client-manager/index.js";
import type { MCPServerConfig } from "../mcp-client-manager/types.js";
import {
  McpjamLeaseError,
  McpjamModelLeaseScope,
  classifyMcpjamLeaseError,
  resolveMcpjamBaseUrl,
} from "../mcpjam-model-lease.js";
import {
  createModelFromString,
  type CreateModelOptions,
} from "../model-factory.js";
import { applyHostConnectionProfile } from "../host-config/host-connection.js";
import {
  UnmatchedToolPolicyNameError,
  buildToolPolicySnapshot,
  validateToolPolicyNames,
  type ToolPolicySnapshot,
} from "../contract/tool-policy.js";
import {
  aggregateEvalRunVerdict,
  type EvalCaseVerdictInput,
  type EvalTrialObservation,
} from "../contract/verdict-aggregate.js";
import {
  EVAL_VERDICT_POLICY_VERSION,
  type EvalVerdictDecision,
} from "../contract/verdict-policy.js";
import { PREDICATES_VERSION } from "../contract/types.js";
import { deriveIterationStageMetadata } from "../eval-result-mapping.js";
import { readSdkVersion } from "../sdk-version.js";
import { redactTelemetryString } from "../telemetry-redaction.js";
import { startSdkRunTelemetry } from "../telemetry.js";
import {
  SuiteFileRunError,
  refusal,
  type SuiteFileRunProblem,
} from "./errors.js";
import { assertImportedToolReferences } from "./import-gate.js";
import {
  attributingModelFactory,
  isTerminalRefusal,
  orgPolicyRefusalCode,
  orgPolicyRefusalMessage,
  refusalMessage,
  resolveInferenceCredentials,
  type ResolvedInferenceCredentials,
} from "./inference.js";
import {
  preflightSuiteFile,
  type PlannedCase,
  type SuiteFilePlan,
} from "./preflight.js";
import {
  LocalEvalRunReportError,
  buildLocalEvalRunReport,
  type LocalEvalRunMetadata,
} from "./report.js";
import { setupStep } from "./deadline.js";
import {
  addHeaderSecrets,
  addServerConfigSecrets,
  createSecretScrubber,
  scrubErrorDetails,
  scrubEvalResultInput,
  scrubIssue,
  scrubIterationEvidence,
} from "./secrets.js";
import {
  createLocalToolPolicyGate,
  type LocalToolPolicyGate,
} from "./tool-policy-gate.js";
import {
  createLocalAuthChallengeObserver,
  type LocalAuthChallengeObserver,
} from "./auth-challenge-observer.js";
import { observeIteration, unstartedIteration } from "./trial-observation.js";
import {
  EvalObserverErrors,
  EvalRunEvents,
  bindRunEvents,
  suiteFileProgress,
} from "../eval-run-events.js";
import type {
  RunSuiteFileOptions,
  SuiteFileAuthRequired,
  SuiteFileCaseRun,
  SuiteFileIterationEvidence,
  SuiteFileRefusalAttribution,
  SuiteFileRunIssue,
  SuiteFileRunResult,
  SuiteFileRunTermination,
  SuiteFileRunVerdict,
  SuiteFileToolPolicyBlock,
} from "./types.js";

/** Upper bound on each cleanup step, so a hung server cannot hang the caller. */
const CLEANUP_TIMEOUT_MS = 10_000;

type LanguageModelFactory = (
  model: string,
  options: CreateModelOptions
) => ReturnType<typeof createModelFromString>;

/**
 * The runner's injectable seams.
 *
 * @internal For the SDK's and the CLI's own tests: a deterministic model
 * double, a manager factory. There is no production switch, flag or
 * environment variable that reaches these — `runSuiteFile` always uses the
 * real model factory and a fresh manager.
 */
export type SuiteFileRunnerRuntime = {
  createLanguageModel?: LanguageModelFactory;
  createClientManager?: () => MCPClientManager;
  now?: () => number;
};

/**
 * Build a runner over explicit seams.
 *
 * @internal See {@link SuiteFileRunnerRuntime}.
 */
export function createSuiteFileRunner(runtime: SuiteFileRunnerRuntime = {}): {
  run: (
    sourceText: string,
    options: RunSuiteFileOptions
  ) => Promise<SuiteFileRunResult>;
} {
  return {
    run: (sourceText, options) =>
      executeSuiteFile(sourceText, options, runtime),
  };
}

/**
 * Run a suite file locally.
 *
 * Throws {@link SuiteFileRunError} for input that cannot run and environments
 * that cannot be set up — before any model or tool call — and, after the
 * cases ran, for a report that fails its own contract (`REPORT_INVALID`).
 * Returns evidence for everything else after execution began, including an
 * interrupted run (with an explicit `termination`). Never uploads anything.
 * Sends one anonymous `sdk_run_completed` per call, except for the CLI, which
 * counts `mcpjam test` itself.
 */
export async function runSuiteFile(
  sourceText: string,
  options: RunSuiteFileOptions
): Promise<SuiteFileRunResult> {
  const telemetry =
    options.surface === "cli" ? undefined : startSdkRunTelemetry("suite_file");
  try {
    const result = await executeSuiteFile(sourceText, options, {});
    void telemetry?.finish(
      result.termination === "aborted"
        ? "aborted"
        : result.passed
          ? "passed"
          : "failed"
    );
    return result;
  } catch (error) {
    const cancelled =
      error instanceof SuiteFileRunError && error.code === "CANCELLED";
    void telemetry?.finish(cancelled ? "aborted" : "errored");
    throw error;
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function cancelledError(phase: "validation" | "setup"): SuiteFileRunError {
  return new SuiteFileRunError({
    code: "CANCELLED",
    phase,
    category: "cancelled",
    message:
      "The run was cancelled before execution began; nothing was measured.",
  });
}

async function bounded(
  what: string,
  work: (() => Promise<unknown>) | undefined
): Promise<string | undefined> {
  if (!work) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`${what} timed out after ${CLEANUP_TIMEOUT_MS}ms`)
            ),
          CLEANUP_TIMEOUT_MS
        );
      }),
    ]);
    return undefined;
  } catch (error) {
    return `${what} failed: ${redactTelemetryString(error instanceof Error ? error.message : String(error))}`;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function messageOf(error: unknown): string {
  return redactTelemetryString(
    error instanceof Error ? error.message : String(error)
  );
}

function transportOf(config: MCPServerConfig): "stdio" | "http" {
  return "command" in config &&
    typeof (config as { command?: unknown }).command === "string"
    ? "stdio"
    : "http";
}

type IterationContext = {
  gate?: LocalToolPolicyGate;
  /** Sign-in challenges this iteration's tool calls hit (never acted on). */
  authChallenges: LocalAuthChallengeObserver;
  refusals: SuiteFileRefusalAttribution[];
  /** What the provider or platform said when it stopped the run. */
  refusalError?: string;
  /** The policy code behind an `orgPolicy` refusal, for the run's issue. */
  orgPolicyCode?: string;
};

type CaseOutcome = {
  run: SuiteFileCaseRun;
  observations: EvalTrialObservation[];
  evalResults: EvalResultInput[];
  blocks: SuiteFileToolPolicyBlock[];
  refusals: SuiteFileRefusalAttribution[];
  issues: SuiteFileRunIssue[];
};

// ── the run ──────────────────────────────────────────────────────────────────

async function executeSuiteFile(
  sourceText: string,
  options: RunSuiteFileOptions,
  runtime: SuiteFileRunnerRuntime
): Promise<SuiteFileRunResult> {
  const now = runtime.now ?? Date.now;
  const startedAt = now();
  if (options.signal?.aborted) throw cancelledError("validation");

  // Steps 1–3. Throws before anything starts.
  const plan = preflightSuiteFile(sourceText, options);
  assertLocalCodeGradingSupported(plan.loaded.resolved);

  // Every secret value this run was handed, scrubbed from everything it
  // returns or throws — see `./secrets.ts`.
  const secrets = createSecretScrubber();
  for (const key of Object.values(options.inference?.providerKeys ?? {})) {
    secrets.add(key);
  }
  for (const binding of Object.values(plan.bindings)) {
    addServerConfigSecrets(secrets, binding.config);
  }

  const warnings = [...plan.warnings];
  const eventErrors = new EvalObserverErrors();
  const events = new EvalRunEvents(
    options.onProgress ? [suiteFileProgress(options.onProgress, warnings)] : [],
    {
      onEvent: options.onEvent,
      errors: eventErrors,
      redact: (text) => secrets.scrub(text),
    }
  );
  events.startRun(
    options.surface,
    plan.cases.length,
    plan.cases.reduce((total, entry) => total + entry.testCase.iterations, 0)
  );

  const runController = new AbortController();
  const forwardAbort = () => runController.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", forwardAbort, { once: true });
  if (options.signal?.aborted) forwardAbort();

  let manager: MCPClientManager | undefined;
  let leaseScope: McpjamModelLeaseScope | undefined;
  let resolvedMcpjam: ResolvedInferenceCredentials["mcpjam"];
  let executed: Awaited<ReturnType<typeof executeCases>> | undefined;
  let failure: unknown;
  let snapshot: ToolPolicySnapshot | undefined;
  try {
    // ── 4. credentials, then connect and discover ────────────────────────────
    events.emit({ type: "setup", stage: "credentials" });
    let credentials: ResolvedInferenceCredentials;
    try {
      credentials = await resolveInferenceCredentials({
        plans: plan.cases.map((entry) => entry.model),
        inference: options.inference,
        timeoutMs: plan.settings.setupTimeoutMs,
        signal: runController.signal,
      });
    } catch (error) {
      if (runController.signal.aborted) throw cancelledError("setup");
      throw error;
    }
    if (credentials.mcpjam) {
      // The platform's extra headers go to its API only, but a refusal could
      // quote one: the credentials among them are known secrets too.
      addHeaderSecrets(secrets, credentials.mcpjam.headers);
      // Every bearer the platform callback hands out is a known secret from
      // then on; the scope and every model share this one wrapped callback.
      const readAuth = credentials.mcpjam.getAuth;
      credentials = {
        ...credentials,
        mcpjam: {
          ...credentials.mcpjam,
          getAuth: async () => {
            const token = await readAuth();
            secrets.add(token);
            return token;
          },
        },
      };
      resolvedMcpjam = credentials.mcpjam;
    }

    const started = await startEvalRun({
      surface: options.surface, clientVersion: options.clientVersion,
      mcpjamAuth: credentials.mcpjam,
      mcpjam: credentials.mcpjam ? {
        baseUrl: credentials.mcpjam.baseUrl, project: credentials.mcpjam.projectId,
      } : undefined,
      plannedIterations: plan.cases.reduce((total, entry) => total + entry.testCase.iterations, 0),
      providers: plan.cases.map((entry) => entry.model.provider),
      usedClientProfile: Boolean(plan.host), signal: runController.signal,
    });
    bindRunEvents(started, events);
    events.emit({ type: "identity", organizationId: started.organizationId, projectId: started.projectId });
    if (!resolvedMcpjam && started.connection) {
      const { auth, baseUrl } = started.connection;
      addHeaderSecrets(secrets, auth.headers);
      resolvedMcpjam = {
        baseUrl,
        projectId: started.projectId,
        getAuth: async () => {
          const token = await auth.getAuth();
          secrets.add(token);
          return token;
        },
        ...(auth.headers ? { headers: auth.headers } : {}),
      };
    }

    manager = runtime.createClientManager
      ? runtime.createClientManager()
      : new MCPClientManager({}, { lazyConnect: true });
    const activeManager = manager;
    const connectFailures: SuiteFileRunProblem[] = [];
    await Promise.all(
      plan.targetServers.map(async (name) => {
        events.emit({ type: "setup", stage: "connect", server: name });
        const binding = plan.bindings[name]!;
        const config = plan.host
          ? applyHostConnectionProfile(binding.config, plan.host.connection)
          : binding.config;
        try {
          await setupStep(
            `Connecting to MCP server "${name}"`,
            plan.settings.setupTimeoutMs,
            runController.signal,
            (signal) => activeManager.connectToServer(name, config, { signal })
          );
        } catch (error) {
          if (runController.signal.aborted) return;
          connectFailures.push({ server: name, message: messageOf(error) });
        }
      })
    );
    if (runController.signal.aborted) throw cancelledError("setup");
    if (connectFailures.length > 0) {
      throw refusal({
        code: "SERVER_CONNECT_FAILED",
        phase: "setup",
        category: "setup",
        summary: "Could not connect to every target server; nothing was run.",
        problems: connectFailures,
      });
    }

    events.emit({ type: "setup", stage: "discover" });
    let byServer: Record<string, ToolSet>;
    try {
      byServer = (await setupStep(
        "Listing the target servers' tools",
        plan.settings.setupTimeoutMs,
        runController.signal,
        () =>
          activeManager.getToolsForAiSdkByServer(plan.targetServers, {
            includeAppOnly: plan.host?.json.respectToolVisibility === false,
            ...(plan.host?.json.modelVisibleMcpToolResults !== undefined
              ? {
                  modelVisibleMcpToolResults:
                    plan.host.json.modelVisibleMcpToolResults,
                }
              : {}),
          })
      )) as unknown as Record<string, ToolSet>;
    } catch (error) {
      if (runController.signal.aborted) throw cancelledError("setup");
      if (error instanceof SuiteFileRunError) throw error;
      throw new SuiteFileRunError({
        code: "TOOL_CATALOG_FAILED",
        phase: "setup",
        category: "setup",
        message: `Could not read the target servers' tool catalogs: ${messageOf(error)}`,
      });
    }

    // The catalog every iteration sees — merged once, refusing collisions the
    // `Object.assign` merge would otherwise resolve silently, then frozen.
    const merged: ToolSet = {};
    const ownerOf = new Map<string, string>();
    const annotations = new Map<string, Record<string, unknown> | undefined>();
    const collisions: SuiteFileRunProblem[] = [];
    for (const name of plan.targetServers) {
      if (!activeManager.hasCachedToolAnnotations(name)) {
        throw new SuiteFileRunError({
          code: "TOOL_CATALOG_FAILED",
          phase: "setup",
          category: "setup",
          message: `The tool catalog for server "${name}" was not captured completely; tool policy cannot be enforced against it.`,
        });
      }
      const serverAnnotations = activeManager.getAllToolAnnotations(name);
      for (const [toolName, tool] of Object.entries(byServer[name] ?? {})) {
        const existing = ownerOf.get(toolName);
        if (existing !== undefined) {
          collisions.push({
            toolName,
            server: name,
            message: `exposes "${toolName}", which server "${existing}" also exposes. A model-visible tool name must be unique across the suite's servers.`,
          });
          continue;
        }
        ownerOf.set(toolName, name);
        merged[toolName] = tool;
        annotations.set(toolName, serverAnnotations[toolName]);
      }
    }
    if (collisions.length > 0) {
      throw refusal({
        code: "TOOL_NAME_CONFLICT",
        phase: "setup",
        category: "setup",
        summary:
          "Target servers expose conflicting tool names; nothing was run.",
        problems: collisions,
      });
    }
    const frozenTools = Object.freeze({ ...merged }) as ToolSet;
    const toolNames = Object.keys(frozenTools);
    const toolServers: ReadonlyMap<string, string> = new Map(ownerOf);

    if (plan.toolPolicy) {
      try {
        warnings.push(
          ...validateToolPolicyNames({
            policy: plan.toolPolicy,
            availableToolNames: toolNames,
          })
        );
      } catch (error) {
        if (error instanceof UnmatchedToolPolicyNameError) {
          throw new SuiteFileRunError({
            code: "TOOL_POLICY_INVALID",
            phase: "setup",
            category: "policy",
            message: `${error.message}. Fix the deny list: a name that matches nothing fences off nothing.`,
            details: {
              problems: error.names.map((toolName) => ({
                toolName,
                message: "does not match any tool the target servers expose.",
              })),
            },
          });
        }
        throw error;
      }
      snapshot = buildToolPolicySnapshot({
        policy: plan.toolPolicy,
        tools: toolNames.map((name) => ({
          name,
          ...(annotations.get(name)
            ? { annotations: annotations.get(name) }
            : {}),
        })),
      });
    }

    assertImportedToolReferences({
      cases: plan.cases.map((entry) => ({
        caseId: entry.testCase.id,
        imported: entry.testCase.import !== undefined,
        toolNames: entry.expectedToolNames,
      })),
      availableToolNames: new Set(toolNames),
    });

    // ── 5. pre-mint platform leases ──────────────────────────────────────────
    const connection = credentials.mcpjam;
    if (connection) {
      leaseScope = new McpjamModelLeaseScope({
        auth: {
          getAuth: connection.getAuth,
          ...(connection.headers ? { headers: connection.headers } : {}),
        },
      });
      const scope = leaseScope;
      const models = [
        ...new Set(
          plan.cases
            .filter((entry) => entry.model.rail === "mcpjam")
            .map((entry) => entry.model.canonicalModel!)
        ),
      ];
      for (const model of models) {
        events.emit({ type: "setup", stage: "lease", model });
        try {
          const client = scope.getClient({
            baseUrl: resolveMcpjamBaseUrl(connection.baseUrl),
            getAuth: scope.auth!.getAuth,
            ...(scope.auth!.headers ? { headers: scope.auth!.headers } : {}),
            project: connection.projectId,
            model,
          });
          await setupStep(
            `Minting an MCPJam lease for ${model}`,
            plan.settings.setupTimeoutMs,
            runController.signal,
            (signal) => client.getLease(signal)
          );
        } catch (error) {
          if (runController.signal.aborted) throw cancelledError("setup");
          if (error instanceof SuiteFileRunError) throw error;
          if (error instanceof McpjamLeaseError) {
            const kind = classifyMcpjamLeaseError(error);
            if (kind === "policy") {
              // The organization's AI-key policy, not the credential: the
              // fix is choosing an organization model, so it reads as a run
              // this configuration cannot do (usage), never as `credentials`.
              throw new SuiteFileRunError({
                code: "AI_POLICY_REFUSED",
                phase: "setup",
                category: "unsupported",
                message: `${orgPolicyRefusalMessage(model, orgPolicyRefusalCode(error))} (${messageOf(error)})`,
              });
            }
            throw new SuiteFileRunError({
              code:
                kind === "billing"
                  ? "BILLING_REFUSED"
                  : kind === "auth"
                    ? "CREDENTIALS_REJECTED"
                    : "PLATFORM_UNAVAILABLE",
              phase: "setup",
              category:
                kind === "billing"
                  ? "billing"
                  : kind === "auth"
                    ? "credentials"
                    : "setup",
              message: `MCPJam refused inference for ${model}: ${messageOf(error)}`,
            });
          }
          throw new SuiteFileRunError({
            code: "PLATFORM_UNAVAILABLE",
            phase: "setup",
            category: "setup",
            message: `Could not mint an MCPJam lease for ${model}: ${messageOf(error)}`,
          });
        }
      }
    }
    if (runController.signal.aborted) throw cancelledError("setup");

    // ── 6. execute ───────────────────────────────────────────────────────────
    executed = await executeCases({
      plan,
      runContext: started,
      tools: frozenTools,
      toolServers,
      snapshot,
      credentials,
      leaseScope,
      manager: activeManager,
      runtime,
      runSignal: runController.signal,
      userSignal: options.signal,
      providerBaseUrls: options.inference.baseUrls,
      events,
      startedAt,
    });
  } catch (error) {
    failure = error;
  } finally {
    // ── 8. cleanup ───────────────────────────────────────────────────────────
    const activeManager = manager;
    const scope = leaseScope;
    const cleanupProblems = [
      await bounded(
        "Disconnecting MCP servers",
        activeManager ? () => activeManager.disconnectAllServers() : undefined
      ),
      await bounded(
        "Releasing MCPJam leases",
        scope ? () => scope.release() : undefined
      ),
    ].filter((problem): problem is string => problem !== undefined);
    options.signal?.removeEventListener("abort", forwardAbort);
    if (executed) {
      executed.issues.push(
        ...cleanupProblems.map((message) => ({
          code: "CLEANUP_FAILED",
          phase: "execution" as const,
          category: "cleanup" as const,
          message,
        }))
      );
    }
  }
  if (failure !== undefined) {
    const aborted = runController.signal.aborted;
    await events.finishRun({ aborted, failure: { error: failure } });
    if (failure instanceof EvalRunStartError) {
      throw new SuiteFileRunError({
        code: failure.code === "CREDENTIALS_MISSING" ? "CREDENTIALS_MISSING"
          : failure.code === "PLATFORM_UNAVAILABLE" ? "PLATFORM_UNAVAILABLE" : "CREDENTIALS_REJECTED",
        phase: "setup", category: failure.code === "PLATFORM_UNAVAILABLE" ? "setup" : "credentials",
        message: failure.message, cause: failure,
      });
    }
    if (failure instanceof SuiteFileRunError) {
      throw new SuiteFileRunError({
        code: failure.code,
        phase: failure.phase,
        category: failure.category,
        message: secrets.scrub(failure.message),
        details: scrubErrorDetails(secrets, failure.details),
      });
    }
    if (runController.signal.aborted) throw cancelledError("setup");
    throw new SuiteFileRunError({
      code: "SETUP_FAILED",
      phase: "setup",
      category: "setup",
      message: secrets.scrub(`Local run setup failed: ${messageOf(failure)}`),
    });
  }

  // ── 7. aggregate and report ────────────────────────────────────────────────
  // The observed text is scrubbed BEFORE the report is built, so its contract
  // validates exactly what is emitted, and nothing else is: identity and
  // closed vocabularies cannot carry a secret (see `./secrets.ts`).
  const observed = executed!;
  let result: SuiteFileRunResult;
  try {
    result = finalize({
      plan,
      executed: {
        ...observed,
        issues: observed.issues.map((issue) => scrubIssue(secrets, issue)),
        outcomes: observed.outcomes.map((outcome) => ({
          ...outcome,
          run: {
            ...outcome.run,
            iterations: outcome.run.iterations.map((iteration) =>
              scrubIterationEvidence(secrets, iteration)
            ),
          },
          issues: outcome.issues.map((issue) => scrubIssue(secrets, issue)),
        })),
      },
      snapshot,
      warnings: warnings.map((warning) => secrets.scrub(warning)),
      startedAt,
      now,
    });
  } catch (error) {
    await events.finishRun({ aborted: false, failure: { error } });
    if (!(error instanceof SuiteFileRunError)) throw error;
    throw new SuiteFileRunError({
      code: error.code,
      phase: error.phase,
      category: error.category,
      message: secrets.scrub(error.message),
      details: scrubErrorDetails(secrets, error.details),
    });
  }
  await events.finishRun({
    aborted: false,
    termination: result.termination,
    passed: result.passed,
  });
  // `onEvent` problems are about the caller's callback, not the eval, so the
  // report leaves them out: it matches a run without the callback.
  const eventWarnings = eventErrors.errors.map(({ message }) =>
    secrets.scrub(message)
  );
  const finalResult =
    eventWarnings.length === 0
      ? result
      : { ...result, warnings: [...result.warnings, ...eventWarnings] };

  const uploadContext: LocalEvalRunUploadContext = {
    suiteId: plan.loaded.resolved.suite.id,
    suiteName: plan.loaded.resolved.suite.name,
    externalRunId: randomUUID(),
    ...(options.filePath ? { filePath: options.filePath } : {}),
    ...(resolvedMcpjam
      ? {
          projectId: resolvedMcpjam.projectId,
          baseUrl: resolveMcpjamBaseUrl(resolvedMcpjam.baseUrl),
          getAuth: resolvedMcpjam.getAuth,
          ...(resolvedMcpjam.headers
            ? { headers: { ...resolvedMcpjam.headers } }
            : {}),
        }
      : {}),
    serverNames: Object.keys(options.servers),
    expectedIterations: plan.cases.reduce(
      (total, entry) => total + entry.testCase.iterations,
      0
    ),
    ...(finalResult.termination === "aborted"
      ? { terminalStatus: "cancelled" as const }
      : {}),
    verdictPolicy: {
      verdictPolicyVersion: EVAL_VERDICT_POLICY_VERSION,
      defaults: {
        repetitions: plan.loaded.resolved.defaults.iterations,
        passThreshold: plan.loaded.resolved.defaults.passThreshold,
        ...(plan.loaded.authored.defaults?.validity
          ? { validity: plan.loaded.authored.defaults.validity }
          : {}),
      },
      cases: plan.cases.map((entry) => ({
        caseId: entry.testCase.id,
        repetitions: entry.testCase.iterations,
        passThreshold: entry.testCase.passThreshold,
        executionVariants: [
          {
            provider: entry.model.provider,
            model: entry.model.canonicalModel ?? entry.model.effectiveModel,
          },
        ],
      })),
    },
    results: observed.outcomes.flatMap((outcome) =>
      outcome.evalResults.map((entry) => scrubEvalResultInput(secrets, entry))
    ),
  };

  const uploadTarget = {
    ...(resolvedMcpjam?.projectId ? { projectId: resolvedMcpjam.projectId } : {}),
    ...(resolvedMcpjam?.projectName ? { projectName: resolvedMcpjam.projectName } : {}),
    ...(plan.loaded.resolved.suite.id ? { suiteId: plan.loaded.resolved.suite.id } : {}),
    ...(options.filePath ? { filePath: options.filePath } : {}),
  };
  const uploadRun = (reporter = options.uploadReporter) =>
    uploadLocalEvalRun(uploadContext, reporter);

  if (options.upload) {
    const upload = await uploadRun();
    return {
      ...finalResult,
      report: applyUploadOutcomeToReport(finalResult.report, upload),
      upload,
      uploadTarget,
      uploadRun,
    };
  }

  return { ...finalResult, uploadTarget, uploadRun };
}

async function executeCases(args: {
  plan: SuiteFilePlan;
  runContext: EvalRunContext;
  tools: ToolSet;
  toolServers: ReadonlyMap<string, string>;
  snapshot: ToolPolicySnapshot | undefined;
  credentials: ResolvedInferenceCredentials;
  leaseScope: McpjamModelLeaseScope | undefined;
  manager: MCPClientManager;
  runtime: SuiteFileRunnerRuntime;
  runSignal: AbortSignal;
  userSignal: AbortSignal | undefined;
  providerBaseUrls: CreateModelOptions["baseUrls"] | undefined;
  events: EvalRunEvents;
  startedAt: number;
}): Promise<{
  outcomes: CaseOutcome[];
  termination: SuiteFileRunTermination;
  issues: SuiteFileRunIssue[];
}> {
  const outcomes: CaseOutcome[] = [];
  const issues: SuiteFileRunIssue[] = [];
  let stoppedBy: SuiteFileRefusalAttribution | undefined;
  const total = args.plan.cases.length;
  for (const [index, planned] of args.plan.cases.entries()) {
    if (args.runSignal.aborted || stoppedBy) {
      outcomes.push(
        notStartedCase(
          planned,
          args.runSignal.aborted ? "cancelled" : "skipped",
          args.startedAt
        )
      );
      args.events.emit({ type: "caseNotStarted", caseId: planned.testCase.id });
      continue;
    }
    args.events.emit({
      type: "caseStart",
      caseId: planned.testCase.id,
      index,
      total,
      iterations: planned.testCase.iterations,
    });
    const outcome = await executeCase({
      ...args,
      planned,
      onStop: (kind) => (stoppedBy ??= kind),
    });
    outcomes.push(outcome);
    issues.push(...outcome.issues);
  }
  const termination: SuiteFileRunTermination = args.userSignal?.aborted
    ? "aborted"
    : stoppedBy
      ? "stopped"
      : outcomes.every((outcome) => outcome.run.state === "completed")
        ? "completed"
        : "aborted";
  return { outcomes, termination, issues };
}

function importEvidence(
  planned: PlannedCase,
  startedAt: number
): SuiteFileCaseRun["import"] {
  const claim = planned.testCase.import;
  if (!claim || (claim.status !== "exact" && claim.status !== "approximated"))
    return undefined;
  const decision = planned.importDecision;
  return {
    status: claim.status,
    ...(claim.sourceCaseKey !== undefined
      ? { sourceCaseKey: claim.sourceCaseKey }
      : {}),
    ...(decision?.status === "approved_approximation"
      ? {
          approval: {
            reason: decision.reason,
            approvedAt: new Date(startedAt).toISOString(),
            actor: "local-invocation" as const,
          },
        }
      : {}),
  };
}

function baseCaseRun(
  planned: PlannedCase,
  startedAt: number
): Omit<
  SuiteFileCaseRun,
  "state" | "iterations" | "evaluationConfigHash" | "scorerIds"
> {
  const { testCase, model } = planned;
  const imported = importEvidence(planned, startedAt);
  return {
    caseId: testCase.id,
    title: testCase.title,
    ...(testCase.intent !== undefined ? { intent: testCase.intent } : {}),
    ...(testCase.kind !== undefined ? { kind: testCase.kind } : {}),
    isNegativeTest: testCase.isNegativeTest,
    declaredModel: model.declaredModel,
    ...(model.declaredProvider !== undefined
      ? { declaredProvider: model.declaredProvider }
      : {}),
    effectiveModel: model.effectiveModel,
    rail: model.rail,
    provider: model.provider,
    configuredIterations: testCase.iterations,
    passThreshold: testCase.passThreshold,
    judge: planned.judge,
    ...(imported ? { import: imported } : {}),
  };
}

function notStartedCase(
  planned: PlannedCase,
  status: "cancelled" | "skipped",
  startedAt: number
): CaseOutcome {
  const snapshot = planned.test.getEvaluationConfigSnapshot();
  const iterations = Array.from(
    { length: planned.testCase.iterations },
    (_, index) => unstartedIteration(index + 1, status)
  );
  return {
    run: {
      ...baseCaseRun(planned, startedAt),
      evaluationConfigHash: snapshot.hash,
      scorerIds: snapshot.definitions.map((definition) => definition.scorerId),
      state: "notStarted",
      iterations: iterations.map((entry) => entry.evidence),
    },
    observations: iterations.map((entry) => entry.observation),
    evalResults: [],
    blocks: [],
    refusals: [],
    issues: [],
  };
}

/**
 * One line per challenged server and case. Only the challenge's short tokens
 * (`error`, `scope`) are quoted; its free-text description stays on the
 * iteration evidence.
 */
function authRequiredIssueMessage(
  first: SuiteFileAuthRequired,
  challengedIterations: number,
  totalIterations: number
): string {
  const server =
    first.server !== undefined ? `Server "${first.server}"` : "A target server";
  const detail = [
    `${challengedIterations} of ${totalIterations} iteration${totalIterations === 1 ? "" : "s"}`,
    first.challenge.error,
    first.challenge.requiredScope !== undefined
      ? `scope "${first.challenge.requiredScope}"`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  return `${server} asked for sign-in when "${first.toolName}" was called (${detail.join("; ")}). A local run never signs in: bind a credential for ${first.server !== undefined ? `"${first.server}"` : "that server"} and run again.`;
}

async function executeCase(args: {
  plan: SuiteFilePlan;
  runContext: EvalRunContext;
  planned: PlannedCase;
  tools: ToolSet;
  toolServers: ReadonlyMap<string, string>;
  snapshot: ToolPolicySnapshot | undefined;
  credentials: ResolvedInferenceCredentials;
  leaseScope: McpjamModelLeaseScope | undefined;
  manager: MCPClientManager;
  runtime: SuiteFileRunnerRuntime;
  runSignal: AbortSignal;
  providerBaseUrls: CreateModelOptions["baseUrls"] | undefined;
  startedAt: number;
  events: EvalRunEvents;
  onStop: (kind: SuiteFileRefusalAttribution) => void;
}): Promise<CaseOutcome> {
  const { plan, planned } = args;
  const caseId = planned.testCase.id;
  const model = planned.model;
  const caseController = new AbortController();
  const forward = () => caseController.abort(args.runSignal.reason);
  args.runSignal.addEventListener("abort", forward, { once: true });
  if (args.runSignal.aborted) forward();

  // Contexts in the order EvalTest cloned executors, and by the prompt results
  // each clone returned — the link from an `IterationResult` back to the gate
  // and refusals that belong to it.
  const contexts: IterationContext[] = [];
  const ownerOf = new WeakMap<PromptResult, IterationContext>();
  const baseFactory = args.runtime.createLanguageModel ?? createModelFromString;
  const connection = args.credentials.mcpjam;
  const root = new HostRunner({
    // A template that leaves Progressive tools unset means Auto by it.
    ...(plan.host
      ? { host: plan.host.json, progressiveToolDiscoveryWhenUnset: "auto" }
      : {}),
    model: model.effectiveModel,
    tools: args.tools,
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
    ...(plan.settings.systemPrompt !== undefined
      ? { systemPrompt: plan.settings.systemPrompt }
      : {}),
    ...(plan.settings.temperature !== undefined
      ? { temperature: plan.settings.temperature }
      : {}),
    maxSteps: plan.settings.maxSteps,
    mcpClientManager: args.manager,
  } as ConstructorParameters<typeof HostRunner>[0]);

  const cloneFor = (overrides: Record<string, unknown>): HostExecutor => {
    const context: IterationContext = {
      refusals: [],
      authChallenges: createLocalAuthChallengeObserver({
        serverOf: (toolName) => args.toolServers.get(toolName),
      }),
    };
    // Innermost, so it sees exactly what the server answered; a call the
    // policy gate refuses never reaches it.
    const observedTools = context.authChallenges.wrap(args.tools);
    if (args.snapshot) {
      context.gate = createLocalToolPolicyGate({
        snapshot: args.snapshot,
        caseId,
        // Rewritten once the iteration's number is known (see below).
        iterationNumber: 0,
      });
    }
    contexts.push(context);
    const clone = root.withOptions({
      ...overrides,
      ...(context.gate
        ? {
            tools: context.gate.wrap(observedTools),
            policyBlockedToolCallIds: context.gate.blockedToolCallIds,
          }
        : { tools: observedTools }),
      createLanguageModel: attributingModelFactory(
        baseFactory,
        model.rail,
        (kind, error) => {
          context.refusals.push(kind);
          if (isTerminalRefusal(kind)) {
            // Kept, because the abort below cancels this iteration's own
            // promise before its error can be recorded (see the loop below).
            if (kind === "orgPolicy") {
              context.orgPolicyCode ??= orgPolicyRefusalCode(error);
            }
            context.refusalError ??=
              kind === "orgPolicy"
                ? `${orgPolicyRefusalMessage(model.effectiveModel, context.orgPolicyCode)} (${refusalMessage(error)})`
                : refusalMessage(error);
            args.onStop(kind);
            caseController.abort(
              new Error(
                kind === "credentials"
                  ? "stopped: the model credentials were rejected"
                  : kind === "orgPolicy"
                    ? "stopped: the organization requires its own provider keys"
                    : "stopped: inference was refused for a billing reason"
              )
            );
          }
        },
        // A retry that recovered: the transient refusals before it caused
        // nothing, and must not be named as the cause of a later failure.
        () => {
          context.refusals = context.refusals.filter(isTerminalRefusal);
        }
      ),
    });
    return {
      run: async (message, runOptions) => {
        const result = await clone.run(message, runOptions);
        ownerOf.set(result, context);
        return result;
      },
      withOptions: (next) => cloneFor({ ...overrides, ...next }),
      getPromptHistory: () => clone.getPromptHistory(),
      resetPromptHistory: () => clone.resetPromptHistory(),
      getHostSnapshot: () => clone.getHostSnapshot(),
      getServerReplayConfigs: () => clone.getServerReplayConfigs?.(),
    };
  };
  const executor: HostExecutor = {
    run: () =>
      Promise.reject(
        new Error("internal: the local runner never runs its root executor")
      ),
    withOptions: (overrides) => cloneFor(overrides ?? {}),
    getPromptHistory: () => [],
    resetPromptHistory: () => {},
    getHostSnapshot: () => root.getHostSnapshot(),
  };

  const issues: SuiteFileRunIssue[] = [];
  let details: IterationResult[] = [];
  let billingRefused = false;
  let evaluationConfig = planned.test.getEvaluationConfigSnapshot();
  try {
    const result = await planned.test.run(executor, {
      iterations: planned.testCase.iterations,
      concurrency: plan.settings.concurrency,
      retries: 0,
      timeoutMs: plan.settings.iterationTimeoutMs,
      // Explicit: a local run never reports, whatever MCPJAM_API_KEY says.
      mcpjam: { enabled: false },
      // Analytics belong to the caller, and the CLI's
      // opt-outs (`--no-telemetry`, a persisted choice) are invisible here.
      __suppressTelemetry: true,
      __evalRunContext: args.runContext,
      signal: caseController.signal,
    });
    details = result.iterationDetails;
    if (result.evaluationConfig) evaluationConfig = result.evaluationConfig;
    for (const observerError of result.observerErrors ?? []) {
      issues.push({
        code: "OBSERVER_FAILED",
        phase: "execution",
        category: "observer",
        message: observerError.message,
        caseId,
      });
    }
  } catch (error) {
    const billing = error instanceof EvalBillingError;
    if (billing) {
      billingRefused = true;
      details = planned.test.getResults()?.iterationDetails ?? [];
      args.onStop("billing");
    }
    issues.push({
      code: billing ? "BILLING_REFUSED" : "INTERNAL_ERROR",
      phase: "execution",
      category: billing ? "billing" : "internal",
      message: `The case could not be executed: ${messageOf(error)}`,
      caseId,
    });
  } finally {
    args.runSignal.removeEventListener("abort", forward);
  }

  const observations: EvalTrialObservation[] = [];
  const evalResults: EvalResultInput[] = [];
  const evidence: SuiteFileIterationEvidence[] = [];
  const blocks: SuiteFileToolPolicyBlock[] = [];
  const refusals: SuiteFileRefusalAttribution[] = [];
  let orgPolicyCode: string | undefined;
  const challenged = new Map<
    string,
    { first: SuiteFileAuthRequired; iterations: number[] }
  >();
  for (let index = 0; index < planned.testCase.iterations; index += 1) {
    const iterationNumber = index + 1;
    const recorded = details[index];
    if (!recorded && billingRefused) {
      const unstarted = unstartedIteration(iterationNumber, "skipped");
      observations.push(unstarted.observation);
      evidence.push(unstarted.evidence);
      continue;
    }
    if (!recorded) {
      // EvalTest itself failed: nothing about this iteration was observed.
      const unstarted = unstartedIteration(iterationNumber, "skipped");
      observations.push({ status: "failed" });
      evidence.push({
        ...unstarted.evidence,
        status: "failed",
        error: "the case could not be executed",
      });
      continue;
    }
    const firstPrompt = recorded.prompts?.[0];
    const context =
      (firstPrompt ? ownerOf.get(firstPrompt) : undefined) ?? contexts[index];
    // The iteration whose own call was refused ran, and failed with a named
    // cause — whatever EvalTest recorded. The abort that stopped the case can
    // cancel its promise first ("Eval run cancelled"), and a refusal a
    // provider SDK could not parse leaves no message at all, so the refusal's
    // own words are recorded here.
    const refusalError = context?.refusals.some(isTerminalRefusal)
      ? context.refusalError
      : undefined;
    const iteration: IterationResult =
      refusalError !== undefined && recorded.status !== "completed"
        ? {
            ...recorded,
            status:
              recorded.status === "cancelled" ? "failed" : recorded.status,
            error: refusalError,
          }
        : recorded;
    const iterationBlocks = (context?.gate?.blocks ?? []).map((block) => ({
      ...block,
      iterationNumber,
    }));
    const refusal =
      context?.refusals.find(isTerminalRefusal) ?? context?.refusals[0];
    let stage: Record<string, unknown> | undefined;
    try {
      stage = deriveIterationStageMetadata({
        iteration,
        ...(planned.expectedToolCalls
          ? { expectedToolCalls: planned.expectedToolCalls }
          : {}),
        ...(planned.predicates ? { predicates: planned.predicates } : {}),
        caseIdentity: {
          caseId,
          isNegativeTest: planned.testCase.isNegativeTest,
          ...(planned.testCase.expectedOutput !== undefined
            ? { expectedOutput: planned.testCase.expectedOutput }
            : {}),
        },
        policyBlocks: iterationBlocks,
        authored: planned.stageCase,
      });
    } catch {
      stage = undefined;
    }
    let observed: ReturnType<typeof observeIteration>;
    try {
      observed = observeIteration({
        iteration,
        iterationNumber,
        evaluationConfig,
        ...(refusal !== undefined && iteration.status !== "completed"
          ? { refusal }
          : {}),
        policyBlocks: iterationBlocks,
        ...(stage ? { stage } : {}),
      });
    } catch (error) {
      issues.push({
        code: "EVIDENCE_INVALID",
        phase: "execution",
        category: "integrity",
        message: `Iteration ${iterationNumber} produced evidence the verdict policy cannot read: ${messageOf(error)}`,
        caseId,
        iterationNumber,
      });
      observations.push({ status: "failed" });
      evidence.push({
        ...unstartedIteration(iterationNumber, "skipped").evidence,
        status: "failed",
        error: "evidence could not be read",
      });
      continue;
    }
    if (iteration.captureError) {
      issues.push({
        code: "CAPTURE_LIMIT_EXCEEDED",
        phase: "execution",
        category: "integrity",
        message: `Iteration ${iterationNumber} exceeded the evidence capture limit; its transcript was not retained.`,
        caseId,
        iterationNumber,
      });
    }
    observations.push(observed.observation);
    evalResults.push(
      iterationToEvalResult(iteration, index, {
        caseId,
        caseTitle: planned.testCase.title,
        ...(planned.testCase.intent !== undefined
          ? { intent: planned.testCase.intent }
          : {}),
        provider: model.provider,
        model: model.canonicalModel ?? model.effectiveModel,
        ...(planned.expectedToolCalls
          ? { expectedToolCalls: planned.expectedToolCalls }
          : {}),
        ...(evaluationConfig ? { evaluationConfig } : {}),
        failOnToolError: true,
      })
    );
    const authRequired = context?.authChallenges.authRequired();
    evidence.push(
      authRequired ? { ...observed.evidence, authRequired } : observed.evidence
    );
    if (authRequired) {
      const key = authRequired.server ?? "";
      const entry = challenged.get(key);
      if (entry) entry.iterations.push(iterationNumber);
      else
        challenged.set(key, {
          first: authRequired,
          iterations: [iterationNumber],
        });
    }
    blocks.push(...iterationBlocks);
    if (refusal !== undefined && iteration.status !== "completed") {
      refusals.push(refusal);
      if (refusal === "orgPolicy") orgPolicyCode ??= context?.orgPolicyCode;
    }
  }

  for (const { first, iterations } of challenged.values()) {
    issues.push({
      code: "AUTHORIZATION_REQUIRED",
      phase: "execution",
      category: "authorization",
      message: authRequiredIssueMessage(
        first,
        iterations.length,
        planned.testCase.iterations
      ),
      caseId,
      ...(iterations.length === 1 ? { iterationNumber: iterations[0] } : {}),
    });
  }

  for (const kind of new Set(refusals)) {
    if (kind === "credentials") {
      issues.push({
        code: "CREDENTIALS_REJECTED",
        phase: "execution",
        category: "credentials",
        message: `The ${model.rail === "mcpjam" ? "MCPJam platform" : `${model.provider} provider`} rejected the credentials for ${model.effectiveModel}; the remaining work was not started.`,
        caseId,
      });
    } else if (kind === "orgPolicy") {
      issues.push({
        code: "AI_POLICY_REFUSED",
        phase: "execution",
        category: "unsupported",
        message: `${orgPolicyRefusalMessage(model.effectiveModel, orgPolicyCode)} The remaining work was not started.`,
        caseId,
      });
    } else if (kind === "billing") {
      issues.push({
        code: "BILLING_REFUSED",
        phase: "execution",
        category: "billing",
        message: `${model.rail === "mcpjam" ? "MCPJam" : `The ${model.provider} provider`} refused inference for ${model.effectiveModel} for a billing reason (credits, quota or a spend budget); the remaining work was not started.`,
        caseId,
      });
    }
  }

  const state = evidence.some(
    (entry) =>
      entry.status === "cancelled" ||
      entry.status === "skipped" ||
      entry.status === "pending"
  )
    ? "interrupted"
    : "completed";
  const run: SuiteFileCaseRun = {
    ...baseCaseRun(planned, args.startedAt),
    evaluationConfigHash: evaluationConfig.hash,
    scorerIds: evaluationConfig.definitions.map(
      (definition) => definition.scorerId
    ),
    state,
    iterations: evidence,
  };
  args.events.emit({ type: "caseFinish", caseId, state });
  return { run, observations, evalResults, blocks, refusals, issues };
}

function finalize(args: {
  plan: SuiteFilePlan;
  executed: Awaited<ReturnType<typeof executeCases>>;
  snapshot: ToolPolicySnapshot | undefined;
  warnings: string[];
  startedAt: number;
  now: () => number;
}): SuiteFileRunResult {
  const { plan, executed } = args;
  const issues = [...executed.issues];
  const inputs: EvalCaseVerdictInput[] = executed.outcomes.map((outcome) => ({
    caseId: outcome.run.caseId,
    configuredTrials: outcome.run.configuredIterations,
    effectivePassThreshold: outcome.run.passThreshold,
    trials: outcome.observations,
  }));
  let decision: EvalVerdictDecision | null = null;
  try {
    decision = aggregateEvalRunVerdict({
      policy: plan.validity,
      cases: inputs,
    });
  } catch (error) {
    issues.push({
      code: "DECISION_INVALID",
      phase: "reporting",
      category: "integrity",
      message: `The run's evidence could not be aggregated: ${messageOf(error)}`,
    });
  }
  const byCase = new Map(
    (decision?.cases ?? []).map((entry) => [entry.caseId, entry])
  );
  const cases = executed.outcomes.map((outcome) => {
    const aggregation = byCase.get(outcome.run.caseId);
    return {
      ...outcome.run,
      ...(aggregation && outcome.run.state !== "notStarted"
        ? { aggregation }
        : {}),
    };
  });
  const complete =
    executed.termination === "completed" &&
    cases.every((entry) => entry.state === "completed");
  const verdict: SuiteFileRunVerdict =
    !complete || decision === null ? "notEstablished" : decision.verdict;
  const blocks = executed.outcomes.flatMap((outcome) => outcome.blocks);
  const configuredIterations = cases.reduce(
    (sum, entry) => sum + entry.configuredIterations,
    0
  );
  const executedIterations = cases.reduce(
    (sum, entry) =>
      sum +
      entry.iterations.filter(
        (iteration) =>
          !["cancelled", "skipped", "pending"].includes(iteration.status)
      ).length,
    0
  );
  const systemPromptSource: LocalEvalRunMetadata["execution"]["settings"]["systemPrompt"] =
    plan.settings.systemPrompt !== undefined
      ? "authored"
      : plan.host?.json.systemPrompt
        ? "host"
        : "default";
  const temperature =
    plan.settings.temperature ??
    (plan.host ? (plan.host.json.temperature ?? null) : null);
  const clientInfo = plan.host?.connection.clientInfo as
    { name?: unknown; version?: unknown } | undefined;
  const reportInput = {
    execution: {
      mode: "local" as const,
      engine: "emulated" as const,
      host: {
        templateId: plan.host?.id ?? null,
        ...(clientInfo && typeof clientInfo.name === "string"
          ? {
              clientInfo: {
                name: clientInfo.name,
                ...(typeof clientInfo.version === "string"
                  ? { version: clientInfo.version }
                  : {}),
              },
            }
          : {}),
        ...(plan.host?.connection.supportedProtocolVersions
          ? {
              supportedProtocolVersions: [
                ...plan.host.connection.supportedProtocolVersions,
              ],
            }
          : {}),
      },
      sdkVersion: readSdkVersion(),
      evaluatorVersion: `predicates-v${PREDICATES_VERSION}`,
      declaredHosts: plan.declaredHosts.map((entry) => ({
        ...entry,
        executed: false as const,
      })),
      declaredEnvironment: plan.declaredEnvironment
        ? { name: plan.declaredEnvironment, resolved: false as const }
        : null,
      servers: plan.targetServers.map((name) => ({
        name,
        source: plan.bindings[name]?.source ?? null,
        transport: transportOf(plan.bindings[name]!.config),
      })),
      settings: {
        concurrency: plan.settings.concurrency,
        iterationTimeoutMs: plan.settings.iterationTimeoutMs,
        maxSteps: plan.settings.maxSteps,
        setupTimeoutMs: plan.settings.setupTimeoutMs,
        systemPrompt: systemPromptSource,
        temperature,
      },
    },
    verdict,
    decision,
    termination: executed.termination,
    complete,
    population: {
      unit: "case" as const,
      cases: cases.length,
      configuredIterations,
      executedIterations,
      notStartedIterations: configuredIterations - executedIterations,
    },
    issues,
    suite: {
      id: plan.loaded.resolved.suite.id,
      ...(plan.loaded.resolved.suite.name !== undefined
        ? { name: plan.loaded.resolved.suite.name }
        : {}),
      schemaVersion: plan.loaded.resolved.schemaVersion,
      sourceHash: plan.sourceHash,
    },
    selection: {
      requested: plan.selection.requested,
      selected: plan.selection.selectedIds,
      skipped: plan.selection.skipped,
    },
    cases,
    toolPolicy: {
      declared: plan.toolPolicy ?? null,
      snapshot: args.snapshot ?? null,
      blocks,
    },
    declaredReportingMode: plan.loaded.resolved.reportingMode,
    warnings: args.warnings,
    durationMs: args.now() - args.startedAt,
  };
  let report;
  try {
    report = buildLocalEvalRunReport(reportInput);
  } catch (error) {
    const message =
      error instanceof LocalEvalRunReportError
        ? error.message
        : messageOf(error);
    throw new SuiteFileRunError({
      code: "REPORT_INVALID",
      phase: "reporting",
      category: "integrity",
      message: `The local run report could not be produced: ${message}`,
    });
  }
  return {
    verdict,
    passed: verdict === "passed",
    termination: executed.termination,
    complete,
    decision,
    cases,
    skippedCases: plan.selection.skipped,
    toolPolicy: {
      ...(plan.toolPolicy ? { declared: plan.toolPolicy } : {}),
      ...(args.snapshot ? { snapshot: args.snapshot } : {}),
      blocks,
    },
    warnings: args.warnings,
    issues,
    report,
  };
}
