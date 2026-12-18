import { startEvalRun, executorProviders } from "./eval-run-start.js";
import { EvalBillingError, EvalPaymentError } from "./eval-iteration-payment.js";
import { awaitWithSignal } from "./abort-signal.js";
import { randomUUID } from "node:crypto";
import {
  createSavedClientRunner,
  type EvalSuiteClientOptions,
  type EvalSuiteSingleClientOptions,
} from "./saved-client-runner.js";
export type {
  EvalSuiteClientOptions,
  EvalSuiteSingleClientOptions,
} from "./saved-client-runner.js";
export { UnsupportedModelSelectionError } from "./saved-client-runner.js";
import { composeAbortSignals } from "./compose-abort-signals.js";
import { formatRunSummaryTable } from "./eval-summary.js";
import type { EvalSelectionManifest } from "./eval-selection.js";
import { canonicalJson, sha256Hex } from "./contract/canonical.js";
import type { HostExecutor } from "./HostExecutor.js";
import type { AnyEvaluator } from "./evaluators/types.js";
import { prepareReportingConfig } from "./eval-reporting-config.js";
import type { LatencyBreakdown } from "./types.js";
import { calculateLatencyStats, type LatencyStats } from "./percentiles.js";
import type {
  EvalReportingReceipt,
  EvalExpectedToolCall,
  EvalResultInput,
  MCPJamReportingConfig,
  SelectedEvalClient,
} from "./eval-reporting-types.js";
import { EvalTest, countsAsSuccess } from "./EvalTest.js";
import type {
  EvalTestRunOptions,
  EvalRunResult,
  IterationResult,
} from "./EvalTest.js";
import {
  captureEvalReporting,
  notRequestedReceipt,
} from "./eval-reporting-receipt.js";
import { McpjamModelLeaseScope } from "./mcpjam-model-lease.js";
import {
  suiteTestResultsToEvalResultInputs,
  variantFromExecutor,
} from "./eval-result-mapping.js";
import { aggregateEvaluationConfigHash } from "./contract/derive.js";
import { resolveServerReplayConfigs } from "./server-replay-configs.js";
import { buildHostSnapshotMetadata } from "./host-config/internal.js";
import type { EvalToolCallMatchResult } from "./matchers.js";
import { assertValidMatchOptions, type EvalMatchOptions } from "./matchers.js";
import { gateInputFromSuiteResult, type GateReport } from "./gates.js";
import {
  applyRunGateExitCode,
  combineClientGates,
  decideRunGate,
  mergeEvaluationConfigs,
  preflightRunGate,
  printEvalRunVerdict,
  verdictCases,
} from "./eval-run-verdict.js";

/**
 * Configuration for an EvalSuite
 */
export interface EvalSuiteConfig {
  name?: string;
  defaults?: { iterations?: number; evaluators?: readonly AnyEvaluator[] };
  mcpjam?: MCPJamReportingConfig;
  /** Default matcher policy for expectation-bearing tests in this suite. */
  matchOptions?: EvalMatchOptions;
}

/**
 * Result for a single test within the suite
 */
export interface TestResult {
  name: string;
  result: EvalRunResult;
}

/**
 * Result of running an EvalSuite
 */
export interface EvalSuiteResult {
  selection?: EvalSelectionManifest;
  runEvaluationsByCase?: Record<
    string,
    import("./run-evaluators.js").CaseRunEvaluation
  >;
  tests: Map<string, EvalRunResult>;
  aggregate: {
    iterations: number;
    successes: number;
    failures: number;
    accuracy: number;
    tokenUsage: {
      total: number;
      perTest: number[];
    };
    latency: {
      e2e: LatencyStats;
      llm: LatencyStats;
      mcp: LatencyStats;
    };
  };
  /** The `gate` option's decision for this run, when one was set. */
  gate?: GateReport;
}

/** One client's run inside a multi-client `runWithClient` call. */
export interface EvalSuiteClientRunResult extends EvalSuiteResult {
  /** The saved client and version this run executed. */
  client: SelectedEvalClient;
  receipt: EvalReportingReceipt;
}

/** A client whose setup or run threw. The other clients were not cancelled. */
export interface EvalSuiteClientRunFailure {
  /** The name or ID as requested — resolution may be what failed. */
  client: string;
  error: unknown;
}

/**
 * Result of `runWithClient` with several clients. The top-level fields
 * aggregate every client that ran; `tests` is keyed `"<client> / <test>"`.
 */
export interface EvalSuiteMultiClientResult extends EvalSuiteResult {
  runGroupId: string;
  /** Keyed by the client name or ID as requested. */
  clients: Record<string, EvalSuiteClientRunResult>;
  failures: Record<string, EvalSuiteClientRunFailure>;
}

/** Same cap as a hosted multi-client launch. */
const MAX_RUN_GROUP_CLIENTS = 10;

type RunOptions = Omit<EvalTestRunOptions, "iterations"> & {
  iterations?: number;
};

/** Everything one run reads and writes, so several can run side by side. */
type RunScope = {
  tests: Map<string, EvalTest>;
  selection: EvalSelectionManifest;
  receipt: EvalReportingReceipt;
  result: EvalSuiteResult | null;
};

/**
 * EvalSuite - Groups multiple EvalTests and provides aggregate metrics
 *
 * @example
 * ```ts
 * const suite = new EvalSuite({ name: "Math" });
 * suite.add(new EvalTest({
 *   id: "c_addition",
 *   name: "addition",
 *   test: async (executor) => {
 *     const r = await executor.run("Add 2+3");
 *     return r.hasToolCall("add");
 *   },
 * }));
 * suite.add(new EvalTest({
 *   id: "c_multiply",
 *   name: "multiply",
 *   test: async (executor) => {
 *     const r = await executor.run("Multiply 4*5");
 *     return r.hasToolCall("multiply");
 *   },
 * }));
 *
 * await suite.run(executor, { iterations: 30 });
 * console.log(suite.accuracy());                 // Aggregate: 0.95
 * console.log(suite.get("addition").accuracy()); // Individual: 0.97
 * ```
 */
export class EvalSuite {
  private running = false;
  private name: string;
  private sourceCases?: EvalTest[];
  private lastSelection?: EvalSelectionManifest;
  private mcpjamConfig?: MCPJamReportingConfig;
  private matchOptions?: EvalMatchOptions;
  private defaults: NonNullable<EvalSuiteConfig["defaults"]>;
  private tests: Map<string, EvalTest> = new Map();
  private lastReportingReceipt: EvalReportingReceipt =
    notRequestedReceipt("disabled");

  getLastReport() {
    return this.lastReportingReceipt.report
      ? structuredClone(this.lastReportingReceipt.report)
      : null;
  }

  getReportingReceipt(): EvalReportingReceipt {
    return structuredClone(this.lastReportingReceipt);
  }

  private lastRunResult: EvalSuiteResult | null = null;

  constructor(config?: EvalSuiteConfig) {
    this.defaults = {
      ...config?.defaults,
      evaluators: [...(config?.defaults?.evaluators ?? [])],
    };
    if (
      this.defaults.iterations !== undefined &&
      (!Number.isSafeInteger(this.defaults.iterations) ||
        this.defaults.iterations < 1)
    )
      throw new TypeError("defaults.iterations must be a positive integer");
    this.name = config?.name ?? "EvalSuite";
    this.mcpjamConfig = config?.mcpjam;
    this.matchOptions =
      config?.matchOptions === undefined
        ? undefined
        : structuredClone(config.matchOptions);
    assertValidMatchOptions(this.matchOptions ?? {});
  }

  /**
   * Add a test to the suite.
   *
   * Duplicate IDS are rejected for the same reason duplicate names always were,
   * only more so: the suite keys results by name, but everything that outlives
   * the run — hosted history, a lock file, a report row — joins on the declared
   * id. Two cases sharing one id do not collide visibly; they silently merge
   * into one case's history.
   */
  add(test: EvalTest): void {
    if (this.running)
      throw new Error("Cannot add cases while the suite is running");
    const name = test.getName();
    if (this.tests.has(name)) {
      throw new Error(`Test with name "${name}" already exists in suite`);
    }
    const id = test.getId();
    for (const existing of this.tests.values()) {
      if (existing.getId() === id) {
        throw new Error(
          `Test with id "${id}" already exists in suite (as ` +
            `"${existing.getName()}"). A case id is its identity — give this ` +
            `one its own.`
        );
      }
    }
    test.setDefaultMatchOptions(this.matchOptions);
    test.setDefaultEvaluators(this.defaults.evaluators ?? []);
    this.tests.set(name, test);
  }

  /** Select declared case IDs. The source suite and its cases remain unchanged. */
  subset(caseIds: readonly string[]): EvalSuite {
    const wanted = new Set(caseIds);
    if (wanted.size !== caseIds.length)
      throw new TypeError("Duplicate selected case ID");
    const available = new Map(
      this.getAll().map((test) => [test.getId(), test])
    );
    for (const id of wanted)
      if (!available.has(id))
        throw new TypeError(`Unknown selected case ID: ${id}`);
    const selected = new EvalSuite({
      name: this.name,
      defaults: this.defaults,
      mcpjam: this.mcpjamConfig,
      matchOptions: this.matchOptions,
    });
    selected.sourceCases = (this.sourceCases ?? this.getAll()).map(
      (test) =>
        new EvalTest(test.getConfig(), { evaluators: this.defaults.evaluators })
    );
    for (const test of this.getAll())
      if (wanted.has(test.getId()))
        selected.add(new EvalTest(test.getConfig()));
    return selected;
  }

  getSelectionManifest(): EvalSelectionManifest | undefined {
    return this.lastSelection ? structuredClone(this.lastSelection) : undefined;
  }

  private freezeSelection(
    iterations: number,
    failOnToolError: boolean | undefined
  ): EvalSelectionManifest {
    const source = this.sourceCases ?? this.getAll();
    const selected = new Set(this.getAll().map((test) => test.getId()));
    const fingerprint = (tests: EvalTest[]) =>
      sha256Hex(
        canonicalJson(
          tests
            .map((test) => ({
              id: test.getId(),
              name: test.getName(),
              evaluationConfig: test.getEvaluationConfigSnapshot({
                failOnToolError,
              }).hash,
              expectedToolCalls: test.getConfig().expectedToolCalls ?? null,
              expectedOutput: test.getConfig().expectedOutput ?? null,
              intent: test.getConfig().intent ?? null,
              negative: test.getConfig().isNegativeTest ?? false,
              matchOptions: test.getConfig().matchOptions ?? null,
              iterations,
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        )
      );
    return {
      schemaVersion: 1,
      sourceSuite: this.name,
      sourceCaseIds: source.map((test) => test.getId()),
      selectedCaseIds: [...selected],
      cases: source.map((test) => ({
        caseId: test.getId(),
        plannedIterations: selected.has(test.getId()) ? iterations : 0,
        ...(!selected.has(test.getId())
          ? { excludedReason: "not_selected" as const }
          : {}),
      })),
      sourceConfigHash: fingerprint(source),
      selectedConfigHash: fingerprint(this.getAll()),
      scope: selected.size === source.length ? "full" : "selected",
    };
  }

  /**
   * Get a test by name
   */
  get(name: string): EvalTest | undefined {
    return this.tests.get(name);
  }

  /**
   * Get all tests in the suite
   */
  getAll(): EvalTest[] {
    return Array.from(this.tests.values());
  }

  /**
   * Resolve the latest saved client once, then run against its frozen settings.
   *
   * Given several clients, runs the suite against each in parallel. Each
   * client uploads its own run; the runs share one run group, so MCPJam shows
   * them together with one run number. One client failing does not cancel the
   * others — see `failures` on the result.
   */
  async runWithClient(
    client: EvalSuiteClientOptions & { client: string },
    options?: RunOptions
  ): Promise<EvalSuiteResult>;
  async runWithClient(
    client: EvalSuiteClientOptions & { client: readonly string[] },
    options?: RunOptions
  ): Promise<EvalSuiteMultiClientResult>;
  async runWithClient(
    client: EvalSuiteClientOptions,
    options?: RunOptions
  ): Promise<EvalSuiteResult | EvalSuiteMultiClientResult>;
  async runWithClient(
    client: EvalSuiteClientOptions,
    options: RunOptions = {}
  ): Promise<EvalSuiteResult | EvalSuiteMultiClientResult> {
    const baseUrl =
      client.baseUrl ?? options.mcpjam?.baseUrl ?? this.mcpjamConfig?.baseUrl;
    if (typeof client.client !== "string")
      return this.runClientGroup(
        { ...client, baseUrl },
        [...client.client],
        options
      );
    const selection: EvalSuiteSingleClientOptions = {
      ...client,
      client: client.client,
      baseUrl,
    };
    return this.runPrepared(async (signal) => {
      const resolved = await createSavedClientRunner(selection, signal);
      return {
        executor: resolved.executor,
        reporting: {
          ...(options.mcpjam ?? this.mcpjamConfig),
          apiKey: selection.apiKey,
          project: selection.projectId,
          baseUrl: selection.baseUrl,
          selectedClient: resolved.selectedClient,
        },
      };
    }, options);
  }

  async run(
    executor: HostExecutor,
    options: Omit<EvalTestRunOptions, "iterations"> & {
      iterations?: number;
    } = {}
  ): Promise<EvalSuiteResult> {
    return this.runPrepared(executor, options);
  }

  private async runPrepared(
    source:
      | HostExecutor
      | ((signal: AbortSignal) => Promise<{
          executor: HostExecutor;
          reporting: MCPJamReportingConfig;
        }>),
    options: Omit<EvalTestRunOptions, "iterations"> & {
      iterations?: number;
    } = {}
  ): Promise<EvalSuiteResult> {
    this.assertCanStartRun(options);
    this.running = true;
    const leaseScope = new McpjamModelLeaseScope();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dispose: (() => void) | undefined;
    try {
      const controller = new AbortController();
      if (options.runTimeoutMs !== undefined)
        timer = setTimeout(
          () => controller.abort(new Error("Suite deadline exceeded")),
          options.runTimeoutMs
        );
      let reporting = options.mcpjam ?? this.mcpjamConfig;
      const composed = composeAbortSignals(
        [controller.signal, options.signal].filter(
          (signal): signal is AbortSignal => !!signal
        )
      );
      dispose = composed.dispose;
      const signal = composed.signal;
      let executor: HostExecutor;
      if (typeof source === "function") {
        signal.throwIfAborted();
        const prepared = await awaitWithSignal(source(signal), signal);
        reporting = prepared.reporting;
        executor = prepared.executor;
        signal.throwIfAborted();
      } else {
        executor = source;
      }
      return await this.runInternal(
        executor.withOptions({ mcpjamLeaseScope: leaseScope }),
        {
          ...options,
          signal,
          // Execution cancellation must still allow its evidence to be persisted.
          // Only an explicitly authored transport signal cancels reporting.
          mcpjam: reporting,
        }
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      dispose?.();
      this.running = false;
      await leaseScope.release();
    }
  }

  private assertCanStartRun(options: RunOptions): void {
    if (this.running)
      throw new Error(
        "This EvalSuite is already running; create a separate suite for concurrent runs"
      );
    if (
      options.runTimeoutMs !== undefined &&
      (!Number.isSafeInteger(options.runTimeoutMs) ||
        options.runTimeoutMs < 1 ||
        options.runTimeoutMs > 2_147_483_647)
    )
      throw new TypeError(
        "runTimeoutMs must be a positive timer-sized integer"
      );
    this.validateRunOptions(options);
  }

  /**
   * Run every client in parallel, each on its own copy of the cases, its own
   * executor and model leases, and its own upload tagged with a shared
   * `runGroupId` — the SDK equivalent of a hosted multi-client launch.
   */
  private async runClientGroup(
    selection: Omit<EvalSuiteClientOptions, "client">,
    clients: string[],
    options: RunOptions
  ): Promise<EvalSuiteMultiClientResult> {
    if (clients.length === 0)
      throw new TypeError("client must name at least one saved client");
    if (clients.length > MAX_RUN_GROUP_CLIENTS)
      throw new TypeError(
        `runWithClient accepts at most ${MAX_RUN_GROUP_CLIENTS} clients`
      );
    if (clients.some((client) => typeof client !== "string" || !client.trim()))
      throw new TypeError("Each client must be a non-empty name or ID");
    if (new Set(clients).size !== clients.length)
      throw new TypeError("Duplicate client in runWithClient");
    this.assertCanStartRun(options);
    this.running = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dispose: (() => void) | undefined;
    try {
      const controller = new AbortController();
      if (options.runTimeoutMs !== undefined)
        timer = setTimeout(
          () => controller.abort(new Error("Suite deadline exceeded")),
          options.runTimeoutMs
        );
      const composed = composeAbortSignals(
        [controller.signal, options.signal].filter(
          (signal): signal is AbortSignal => !!signal
        )
      );
      dispose = composed.dispose;
      const signal = composed.signal;

      const iterations = options.iterations ?? this.defaults.iterations!;
      this.lastReportingReceipt = notRequestedReceipt("disabled");
      this.lastSelection = this.freezeSelection(
        iterations,
        (options.mcpjam ?? this.mcpjamConfig)?.failOnToolError
      );
      const selectionManifest = this.lastSelection;
      this.preflightGate(
        {
          tests: this.tests,
          selection: selectionManifest,
          receipt: notRequestedReceipt("disabled"),
          result: null,
        },
        options
      );
      const base = options.mcpjam ?? this.mcpjamConfig;
      const runGroupId = base?.runGroupId ?? randomUUID();
      const totalIterations = clients.length * this.tests.size * iterations;
      const completedByClient = new Map<string, number>();

      const settled = await Promise.allSettled(
        clients.map(async (requested): Promise<EvalSuiteClientRunResult> => {
          const leaseScope = new McpjamModelLeaseScope();
          try {
            signal.throwIfAborted();
            const resolved = await awaitWithSignal(
              createSavedClientRunner(
                { ...selection, client: requested },
                signal
              ),
              signal
            );
            signal.throwIfAborted();
            // Each client gets fresh case instances: an EvalTest holds its own
            // run state, and these run at the same time.
            const tests = new Map(
              [...this.tests].map(([name, test]) => {
                const clone = test.clone();
                clone.setDefaultMatchOptions(this.matchOptions);
                return [name, clone] as const;
              })
            );
            const scope: RunScope = {
              tests,
              selection: selectionManifest,
              receipt: notRequestedReceipt("disabled"),
              result: null,
            };
            const result = await this.executeRun(
              scope,
              resolved.executor.withOptions({ mcpjamLeaseScope: leaseScope }),
              {
                ...options,
                signal,
                summary: "none",
                mcpjam: {
                  ...base,
                  apiKey: selection.apiKey,
                  project: selection.projectId,
                  baseUrl: selection.baseUrl,
                  selectedClient: resolved.selectedClient,
                  runGroupId,
                  // A caller's id names the launch; each client's run needs
                  // its own, derived the same way on every retry.
                  ...(base?.externalRunId
                    ? { externalRunId: `${base.externalRunId}:${requested}` }
                    : {}),
                },
                onProgress: options.onProgress
                  ? (completed) => {
                      completedByClient.set(requested, completed);
                      let overall = 0;
                      for (const count of completedByClient.values())
                        overall += count;
                      return options.onProgress!(overall, totalIterations);
                    }
                  : undefined,
              }
            );
            return {
              ...result,
              client: resolved.selectedClient,
              receipt: scope.receipt,
            };
          } finally {
            await leaseScope.release();
          }
        })
      );

      const clientResults: Record<string, EvalSuiteClientRunResult> = {};
      const failures: Record<string, EvalSuiteClientRunFailure> = {};
      settled.forEach((outcome, index) => {
        const requested = clients[index]!;
        if (outcome.status === "fulfilled")
          Object.defineProperty(clientResults, requested, {
            value: outcome.value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        else
          Object.defineProperty(failures, requested, {
            value: { client: requested, error: outcome.reason },
            enumerable: true,
            writable: true,
            configurable: true,
          });
      });
      const ran = Object.entries(clientResults);
      if (ran.length === 0) throw (settled[0] as PromiseRejectedResult).reason;

      const union = new Map<string, EvalRunResult>();
      for (const [requested, result] of ran)
        for (const [name, testResult] of result.tests)
          union.set(`${requested} / ${name}`, testResult);
      const group: EvalSuiteMultiClientResult = {
        ...this.aggregateResults(union),
        selection: structuredClone(selectionManifest),
        runGroupId,
        clients: clientResults,
        failures,
      };
      this.lastRunResult = group;
      this.lastReportingReceipt = combineReceipts(
        ran.map(([, result]) => result.receipt)
      );
      if (options.summary === "table") {
        for (const [, result] of ran) {
          try {
            console.log(
              `${result.client.name} · v${result.client.versionNumber}\n` +
                formatRunSummaryTable(result, result.receipt)
            );
          } catch {
            /* Formatting is observational. */
          }
        }
        for (const failure of Object.values(failures))
          console.log(
            `${failure.client} · failed: ${errorMessage(failure.error)}`
          );
      }
      if (options.gate) {
        group.gate = combineClientGates(
          ran.map(([requested, result]) => [requested, result.gate] as const),
          Object.values(failures).map(
            (failure) => [failure.client, errorMessage(failure.error)] as const
          )
        );
        applyRunGateExitCode(group.gate);
      }
      for (const [, result] of ran)
        printEvalRunVerdict(
          verdictCases(this.tests, result.tests),
          result.gate,
          options.summary,
          `${result.client.name} · v${result.client.versionNumber}`
        );
      if (options.summary === undefined)
        for (const failure of Object.values(failures))
          console.log(
            `${failure.client} · did not run: ${errorMessage(failure.error)}`
          );
      const errors = Object.values(failures).map((failure) => failure.error);
      if (errors.length && base?.strict)
        throw new AggregateError(
          errors,
          `runWithClient failed for ${errors.length} of ${clients.length} clients`
        );
      return group;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      dispose?.();
      this.running = false;
    }
  }

  private validateRunOptions(
    options: Omit<EvalTestRunOptions, "iterations"> & { iterations?: number }
  ): void {
    const iterations = options.iterations ?? this.defaults.iterations;
    if (!Number.isSafeInteger(iterations) || iterations! < 1)
      throw new TypeError(
        "iterations must be a positive integer (or configure suite defaults.iterations)"
      );
    for (const [key, value] of Object.entries({
      concurrency: options.concurrency,
      timeoutMs: options.timeoutMs,
      runTimeoutMs: options.runTimeoutMs,
      scorerConcurrency: options.scorerConcurrency,
      scorerTimeoutMs: options.scorerTimeoutMs,
      evaluatorConcurrency: options.evaluatorConcurrency,
      evaluatorTimeoutMs: options.evaluatorTimeoutMs,
    })) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
        throw new TypeError(`${key} must be a positive integer`);
    }
    if (
      options.retries !== undefined &&
      (!Number.isSafeInteger(options.retries) || options.retries < 0)
    )
      throw new TypeError("retries must be a non-negative integer");
    if (
      options.evaluatorConcurrency !== undefined &&
      options.scorerConcurrency !== undefined
    )
      throw new TypeError(
        "Choose evaluatorConcurrency or scorerConcurrency, not both"
      );
    if (
      options.evaluatorTimeoutMs !== undefined &&
      options.scorerTimeoutMs !== undefined
    )
      throw new TypeError(
        "Choose evaluatorTimeoutMs or scorerTimeoutMs, not both"
      );
  }

  private async runInternal(
    executor: HostExecutor,
    options: RunOptions = {}
  ): Promise<EvalSuiteResult> {
    this.lastReportingReceipt = notRequestedReceipt("disabled");
    const iterations = options.iterations ?? this.defaults.iterations;
    this.lastSelection = this.freezeSelection(
      iterations!,
      (options.mcpjam ?? this.mcpjamConfig)?.failOnToolError
    );
    const scope: RunScope = {
      tests: this.tests,
      selection: this.lastSelection,
      receipt: this.lastReportingReceipt,
      result: null,
    };
    this.preflightGate(scope, options);
    try {
      return await this.executeRun(scope, executor, options);
    } finally {
      this.lastReportingReceipt = scope.receipt;
      if (scope.result) this.lastRunResult = scope.result;
    }
  }

  /** Reject an unusable `gate` before any iteration runs. */
  private preflightGate(scope: RunScope, options: RunOptions): void {
    if (!options.gate) return;
    const failOnToolError = (options.mcpjam ?? this.mcpjamConfig)
      ?.failOnToolError;
    preflightRunGate(options.gate, {
      selection: scope.selection,
      evaluationConfig: mergeEvaluationConfigs(
        [...scope.tests.values()].map((test) =>
          test.getEvaluationConfigSnapshot({ failOnToolError })
        )
      ),
    });
  }

  /**
   * One run over `scope.tests`. Reads and writes only `scope`, never the
   * suite's `last*` fields, so a multi-client launch can run several at once.
   */
  private async executeRun(
    scope: RunScope,
    executor: HostExecutor,
    options: RunOptions
  ): Promise<EvalSuiteResult> {
    const iterations = options.iterations ?? this.defaults.iterations;
    const plannedIterations = scope.tests.size * iterations!;
    options.signal?.throwIfAborted();
    const suiteReportingConfig = await awaitWithSignal(
      prepareReportingConfig(options.mcpjam ?? this.mcpjamConfig ?? {}),
      options.signal
    );
    if (
      suiteReportingConfig.expectedIterations !== undefined &&
      suiteReportingConfig.expectedIterations !== plannedIterations
    )
      throw new TypeError(
        "expectedIterations must match the suite execution plan"
      );
    suiteReportingConfig.expectedIterations = plannedIterations;
    if (
      scope.selection.scope === "selected" &&
      suiteReportingConfig.enabled !== false &&
      (suiteReportingConfig.apiKey ?? process.env.MCPJAM_API_KEY)
    )
      throw new Error(
        "Hosted subset reporting requires persisted selection support; use mcpjam.enabled=false for a local selected-scope run"
      );
    const runContext =
      options.__evalRunContext ??
      (await startEvalRun({
        ...options,
        mcpjam: suiteReportingConfig,
        plannedIterations,
        providers: executorProviders(executor),
      }));
    let billingError: EvalBillingError | undefined;
    const testResults = new Map<string, EvalRunResult>();

    // Track total progress across all tests
    const totalIterations = plannedIterations;
    let completedIterations = 0;

    // Run each test sequentially to avoid overwhelming the system
    for (const [name, test] of scope.tests) {
      const testOptions: EvalTestRunOptions = {
        ...options,
        iterations: iterations!,
        mcpjam: suiteReportingConfig
          ? {
              ...suiteReportingConfig,
              enabled: false,
            }
          : undefined,
        __suppressMcpjamAutoSave: true,
        __callerOwnsVerdict: true,
        __evalRunContext: runContext,
        onProgress: options.onProgress
          ? (completed, _total) => {
              // Calculate overall progress
              const overallCompleted = completedIterations + completed;
              return options.onProgress!(overallCompleted, totalIterations);
            }
          : undefined,
      };

      try {
        const result = await test.run(executor, testOptions);
        testResults.set(name, result);
        completedIterations += result.iterations;
      } catch (error) {
        if (!(error instanceof EvalBillingError)) throw error;
        billingError = error;
        const partial = test.getResults();
        if (partial) testResults.set(name, partial);
        break;
      }
    }

    // Aggregate results
    const runResult: EvalSuiteResult = {
      ...this.aggregateResults(testResults),
      selection: structuredClone(scope.selection),
    };
    scope.result = runResult;
    const runEvaluationsByCase = Object.fromEntries(
      [...scope.tests].flatMap(([name, test]) => {
        const envelope = testResults.get(name)?.runEvaluation;
        return envelope ? [[test.getId(), envelope]] : [];
      })
    );
    if (Object.keys(runEvaluationsByCase).length)
      runResult.runEvaluationsByCase = runEvaluationsByCase;
    if (options.gate) {
      runResult.gate = decideRunGate(
        gateInputFromSuiteResult(runResult),
        options.gate
      );
      applyRunGateExitCode(runResult.gate);
    }
    try {
      await this.autoSaveSuiteRunIfConfigured(
        scope,
        testResults,
        suiteReportingConfig,
        executor
      );
    } catch (error) {
      if (!billingError) throw error;
    } finally {
      if (options.summary === "table") {
        try {
          console.log(formatRunSummaryTable(runResult, scope.receipt));
        } catch {
          /* Formatting is observational. */
        }
      }
      printEvalRunVerdict(
        verdictCases(scope.tests, testResults),
        runResult.gate,
        options.summary
      );
    }
    if (billingError instanceof EvalPaymentError)
      throw billingError.withProgress(
        runResult.aggregate.iterations,
        plannedIterations
      );
    if (billingError) throw billingError;
    return runResult;
  }

  private async autoSaveSuiteRunIfConfigured(
    scope: RunScope,
    testResults: Map<string, EvalRunResult>,
    config: MCPJamReportingConfig | undefined,
    executor: HostExecutor
  ): Promise<void> {
    if (config?.enabled === false) {
      return;
    }
    const apiKey = config?.apiKey ?? process.env.MCPJAM_API_KEY;
    if (!apiKey?.trim()) {
      scope.receipt = notRequestedReceipt("missing_api_key");
      if (config?.strict) {
        const error = new Error("Strict eval reporting requires an API key");
        scope.receipt = {
          schemaVersion: 1,
          state: "failed",
          acceptedIterations: 0,
          acknowledgedIterations: 0,
          pendingIterations: 0,
          error: { code: "MISSING_API_KEY", message: error.message },
        };
        throw error;
      }
      return;
    }

    const hostSnapshot = executor.getHostSnapshot?.();
    const hostExtras = hostSnapshot
      ? buildHostSnapshotMetadata(
          hostSnapshot as unknown as Record<string, unknown>
        )
      : undefined;
    const results = this.buildEvalResultInputs(
      scope.tests,
      testResults,
      config,
      hostExtras,
      variantFromExecutor(executor)
    );
    if (results.length === 0) {
      return;
    }

    scope.receipt = {
      schemaVersion: 1,
      state: "pending",
      acceptedIterations: results.length,
      acknowledgedIterations: 0,
      pendingIterations: results.length,
    };
    const reporting = await captureEvalReporting({
      ...config,
      executor,
      runEvaluations: scope.result?.runEvaluationsByCase
        ? Object.values(scope.result.runEvaluationsByCase)
        : undefined,
      expectedIterations: Array.from(testResults.values()).reduce(
        (count, result) => count + result.iterations,
        0
      ),
      suiteName: config?.suiteName ?? this.name,
      suiteDescription: config?.suiteDescription,
      serverNames: config?.serverNames,
      serverReplayConfigs: resolveServerReplayConfigs({
        serverReplayConfigs: config?.serverReplayConfigs,
        serverNames: config?.serverNames,
        agent: executor,
      }),
      notes: config?.notes,
      passCriteria: config?.passCriteria,
      externalRunId: config?.externalRunId,
      framework: config?.framework,
      ci: config?.ci,
      apiKey,
      baseUrl: config?.baseUrl,
      strict: config?.strict,
      // One fingerprint for a run that graded each case with its own scorer
      // set; see `aggregateEvaluationConfigHash`.
      ...(() => {
        const hashes = Array.from(testResults.values())
          .map((result) => result.evaluationConfig?.hash)
          .filter((hash): hash is string => Boolean(hash));
        return hashes.length > 0
          ? { evaluationConfigHash: aggregateEvaluationConfigHash(hashes) }
          : {};
      })(),
      results,
    });
    scope.receipt = reporting.receipt;
    if (reporting.receipt.state === "failed" && config?.strict)
      throw reporting.error;
  }

  private buildEvalResultInputs(
    tests: Map<string, EvalTest>,
    testResults: Map<string, EvalRunResult>,
    reporting?: MCPJamReportingConfig,
    hostExtras?: Record<string, string | number | boolean>,
    variant?: { provider?: string; model?: string }
  ): EvalResultInput[] {
    // Null prototype on ALL FOUR of these: they are keyed by test NAME in the
    // same loop, so a test called `__proto__` would run the prototype setter
    // instead of creating an own property and vanish from every one of them.
    // Fixing one and leaving three is worse than fixing none — it reads as
    // handled.
    const expectedToolCallsByTest: Record<string, EvalExpectedToolCall[]> =
      Object.create(null);
    const predicatesByTest: Record<
      string,
      import("./predicates/types.js").Predicate[]
    > = Object.create(null);
    const matchOptionsByTest: Record<
      string,
      import("./matchers.js").EvalMatchOptions | undefined
    > = Object.create(null);
    const caseIdentityByTest: Record<
      string,
      import("./eval-result-mapping.js").EvalCaseIdentity | undefined
    > = Object.create(null);
    for (const [name, test] of tests) {
      const expected = test.getConfig().expectedToolCalls;
      if (expected) {
        expectedToolCallsByTest[name] = expected;
      }
      const predicates = test.getConfig().predicates;
      if (predicates && predicates.length > 0)
        predicatesByTest[name] = predicates;
      matchOptionsByTest[name] = test.getConfig().matchOptions;
      const config = test.getConfig();
      const identity = {
        // Unconditional, unlike its three siblings: `id` is required, so
        // there is no absent case to spread around. `identity` is therefore
        // always non-empty and `caseIdentityByTest` goes from sparse to dense
        // — safe because every reader looks the record up by test NAME and
        // none of them branches on how many entries it holds.
        caseId: config.id,
        // Preserve the unlabelled slice on every modern SDK result. An
        // omitted field means an older producer did not speak to intent.
        intent: config.intent ?? null,
        ...(config.externalCaseId !== undefined
          ? { externalCaseId: config.externalCaseId }
          : {}),
        ...(config.isNegativeTest !== undefined
          ? { isNegativeTest: config.isNegativeTest }
          : {}),
        ...(config.expectedOutput !== undefined
          ? { expectedOutput: config.expectedOutput }
          : {}),
      };
      if (Object.keys(identity).length > 0) {
        caseIdentityByTest[name] = identity;
      }
    }
    return suiteTestResultsToEvalResultInputs(
      testResults,
      Object.keys(expectedToolCallsByTest).length > 0
        ? expectedToolCallsByTest
        : undefined,
      reporting?.failOnToolError,
      hostExtras,
      Object.keys(predicatesByTest).length > 0 ? predicatesByTest : undefined,
      matchOptionsByTest,
      Object.keys(caseIdentityByTest).length > 0
        ? caseIdentityByTest
        : undefined,
      variant
    );
  }

  private aggregateResults(
    testResults: Map<string, EvalRunResult>
  ): EvalSuiteResult {
    const results = Array.from(testResults.values());

    // Aggregate iterations
    const allIterations: IterationResult[] = results.flatMap(
      (r) => r.iterationDetails
    );
    const totalIterations = allIterations.length;
    const totalSuccesses = allIterations.filter(countsAsSuccess).length;
    const totalFailures = totalIterations - totalSuccesses;

    // Aggregate latencies
    const allLatencies: LatencyBreakdown[] = results.flatMap(
      (r) => r.latency.perIteration
    );

    const defaultStats: LatencyStats = {
      min: 0,
      max: 0,
      mean: 0,
      p50: 0,
      p95: 0,
      count: 0,
    };

    const e2eValues = allLatencies.map((l) => l.e2eMs);
    const llmValues = allLatencies.map((l) => l.llmMs);
    const mcpValues = allLatencies.map((l) => l.mcpMs);

    // Token usage
    const totalTokens = results.reduce((sum, r) => sum + r.tokenUsage.total, 0);
    const perTestTokens = results.map((r) => r.tokenUsage.total);

    return {
      tests: testResults,
      aggregate: {
        iterations: totalIterations,
        successes: totalSuccesses,
        failures: totalFailures,
        accuracy: totalIterations > 0 ? totalSuccesses / totalIterations : 0,
        tokenUsage: {
          total: totalTokens,
          perTest: perTestTokens,
        },
        latency: {
          e2e:
            e2eValues.length > 0
              ? calculateLatencyStats(e2eValues)
              : defaultStats,
          llm:
            llmValues.length > 0
              ? calculateLatencyStats(llmValues)
              : defaultStats,
          mcp:
            mcpValues.length > 0
              ? calculateLatencyStats(mcpValues)
              : defaultStats,
        },
      },
    };
  }

  /**
   * Get the aggregate accuracy across all tests
   */
  accuracy(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    return this.lastRunResult.aggregate.accuracy;
  }

  /** Get aggregate recall across expectation-bearing iterations. */
  recall(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    const { tp, fn } = this.toolCounts();
    return tp + fn === 0 ? 0 : tp / (tp + fn);
  }

  /** Get aggregate precision across expectation-bearing iterations. */
  precision(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    const { tp, fp } = this.toolCounts();
    return tp + fp === 0 ? 0 : tp / (tp + fp);
  }

  /**
   * Get the aggregate true positive rate (same as recall)
   */
  truePositiveRate(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    return this.recall();
  }

  /** @deprecated Use unexpectedToolCallRate(). */
  falsePositiveRate(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    const hasExpectations = Array.from(this.tests.values()).some(
      (test) => (test.getConfig().expectedToolCalls?.length ?? 0) > 0
    );
    if (!hasExpectations) {
      const { failures, iterations } = this.lastRunResult.aggregate;
      return iterations > 0 ? failures / iterations : 0;
    }
    return this.unexpectedToolCallRate();
  }

  /** Fraction of expectation-bearing iterations containing an extra call. */
  unexpectedToolCallRate(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    const matches = Array.from(this.lastRunResult.tests.values())
      .flatMap((result) => result.iterationDetails)
      .map((iteration) => iteration.toolMatch)
      .filter((match): match is EvalToolCallMatchResult => Boolean(match));
    if (matches.length === 0) return 0;
    return (
      matches.filter((match) => match.extra.length > 0).length / matches.length
    );
  }

  private toolCounts(): { tp: number; fp: number; fn: number } {
    const perTest = Array.from(this.tests.entries());
    let sawExpected = false;
    const totals = perTest.reduce(
      (totals, [name, test]) => {
        const expectedCount = test.getConfig().expectedToolCalls?.length ?? 0;
        if (expectedCount === 0) return totals;
        sawExpected = true;
        // A multi-client result keys its union by "<client> / <test>", so read
        // each client's own map instead.
        const last = this.lastRunResult!;
        const runs =
          "clients" in last
            ? Object.values((last as EvalSuiteMultiClientResult).clients).map(
                (client) => client.tests
              )
            : [last.tests];
        const iterations = runs.flatMap(
          (tests) => tests.get(name)?.iterationDetails ?? []
        );
        for (const iteration of iterations) {
          const match = iteration.toolMatch;
          if (!match) continue;
          const mismatches = match.argumentMismatches.length;
          totals.tp += Math.max(
            0,
            expectedCount - match.missing.length - mismatches
          );
          totals.fp += match.extra.length + mismatches;
          totals.fn += match.missing.length + mismatches;
        }
        return totals;
      },
      { tp: 0, fp: 0, fn: 0 }
    );
    if (!sawExpected) {
      throw new Error("precision() requires expectedToolCalls");
    }
    return totals;
  }

  /**
   * Get the average token use per iteration across all tests
   */
  averageTokenUse(): number {
    if (!this.lastRunResult) {
      throw new Error("No run results available. Call run() first.");
    }
    const { total } = this.lastRunResult.aggregate.tokenUsage;
    const { iterations } = this.lastRunResult.aggregate;
    return iterations > 0 ? total / iterations : 0;
  }

  /**
   * Get the full suite results
   */
  getResults(): EvalSuiteResult | null {
    return this.lastRunResult;
  }

  /**
   * Get the name of the suite
   */
  getName(): string {
    return this.name;
  }

  /**
   * Get the number of tests in the suite
   */
  size(): number {
    return this.tests.size;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One receipt for a group: failed beats persisted beats not requested. */
function combineReceipts(
  receipts: EvalReportingReceipt[]
): EvalReportingReceipt {
  const sum = (key: "acknowledgedIterations" | "pendingIterations") =>
    receipts.some((receipt) => receipt[key] === null)
      ? null
      : receipts.reduce((total, receipt) => total + (receipt[key] ?? 0), 0);
  const failed = receipts.find((receipt) => receipt.state === "failed");
  const state = failed
    ? "failed"
    : receipts.some((receipt) => receipt.state === "pending")
    ? "pending"
    : receipts.every((receipt) => receipt.state === "persisted")
    ? "persisted"
    : receipts.every((receipt) => receipt.state === "not_requested")
    ? "not_requested"
    : "persisted";
  return {
    schemaVersion: 1,
    state,
    acceptedIterations: receipts.reduce(
      (total, receipt) => total + receipt.acceptedIterations,
      0
    ),
    acknowledgedIterations: sum("acknowledgedIterations"),
    pendingIterations: sum("pendingIterations"),
    ...(failed?.error ? { error: failed.error } : {}),
    ...(state === "not_requested" && receipts[0]?.reason
      ? { reason: receipts[0].reason }
      : {}),
  };
}
