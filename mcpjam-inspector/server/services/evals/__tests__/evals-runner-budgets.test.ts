import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateTextMock = vi.hoisted(() => vi.fn());
const streamTextMock = vi.hoisted(() => vi.fn());
const preparedToolsOverride = vi.hoisted(() => ({
  current: undefined as Record<string, any> | undefined,
}));
const createLlmModelMock = vi.hoisted(() =>
  vi.fn(
    (
      _modelDefinition?: unknown,
      _apiKey?: unknown,
      _baseUrls?: unknown,
      _customProviders?: unknown,
    ) => ({
      id: "mock-model",
    }),
  ),
);

vi.mock("ai", async () => {
  // Keep the real exports (`createUIMessageStream`,
  // `createUIMessageStreamResponse`, `parseJsonEventStream`, `pruneMessages`,
  // etc.) — the engine that `runIterationViaBackend` now drives needs them.
  // Only override `generateText` / `streamText` so the local-AI-SDK and
  // stream-AI-SDK paths can be controlled by these tests.
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
    streamText: (...args: unknown[]) => streamTextMock(...args),
    stepCountIs: vi.fn(() => undefined),
  };
});

vi.mock("@mcpjam/sdk", async () => {
  const actual =
    await vi.importActual<typeof import("@mcpjam/sdk")>("@mcpjam/sdk");
  return {
    ...actual,
    finalizePassedForEval: ({ matchPassed }: { matchPassed: boolean }) =>
      matchPassed,
  };
});

vi.mock("../../../utils/chat-helpers", async () => {
  // PR 3 of the engine consolidation: `runIterationViaBackend` now drives
  // `runChatEngineLoop`, which imports `scrubUnavailableToolHistoryForBackend`
  // / `scrubMcpAppsToolResultsForBackend` / `scrubChatGPTAppsToolResultsForBackend`
  // from this module. Returning only `createLlmModel` here would make those
  // imports `undefined`; the engine's `try/catch` then silently swallows the
  // resulting `TypeError`, runs to a `runSucceeded:false` finish, and the
  // test never sees the fetch we expect. Keep the real exports and override
  // only `createLlmModel` so the local-AI-SDK paths can be inspected.
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-helpers")
  >("../../../utils/chat-helpers");
  return {
    ...actual,
    createLlmModel: (
      modelDefinition: unknown,
      apiKey: unknown,
      baseUrls?: unknown,
      customProviders?: unknown,
    ) => createLlmModelMock(modelDefinition, apiKey, baseUrls, customProviders),
  };
});

// Stub the chat-side tool/system/temperature pipeline. The real implementation
// in `chat-v2-orchestration` pulls in `getSkillToolsAndPrompt`, which touches
// the filesystem outside HOSTED_MODE; the eval test environment doesn't need
// that. Return a minimal `PrepareChatV2Result` shape — the actual tool set
// stays empty (matching `mcpClientManager.getToolsForAiSdk` → `{}`), and the
// engine swap only depends on the named output fields.
// PR 3 of the engine consolidation: `runIterationViaBackend` now drives
// `runChatEngineLoop`, which imports `serializeToolsForConvex` for tool
// serialization and uses `http-tool-calls` for local tool execution. Mirror
// the mocks `assistant-turn.test.ts` uses for the same engine — keep these
// minimal so the engine path can reach its `fetch` to Convex without
// blowing up on test-mode-incompatible dependencies (zod schema conversion
// in tool serialization, etc.).
vi.mock("../../../utils/mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

vi.mock("@/shared/http-tool-calls", () => ({
  hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
  executeToolCallsFromMessages: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(async (options: any) => ({
    allTools: preparedToolsOverride.current ?? {},
    enhancedSystemPrompt: options?.systemPrompt ?? "",
    resolvedTemperature: options?.temperature,
    scrubMessages: (msgs: unknown[]) => msgs,
    progressivePlan: { enabled: false },
    discoveryState: {
      loadedToolIds: new Set<string>(),
      catalogVersion: 0,
    },
  })),
}));

const executeStepsMock = vi.hoisted(() => vi.fn());
vi.mock("../step-executor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../step-executor")>()),
  executeSteps: (...args: unknown[]) => executeStepsMock(...args),
}));
const assistantTurnMock = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (...args: unknown[]) => assistantTurnMock(...args),
}));
// Pass-through unless a test rewrites the options the runner hands the holder
// (to stub the box and observe its heartbeat).
const harnessBoxOptionsOverride = vi.hoisted(() => ({
  current: undefined as ((options: any) => any) | undefined,
}));
vi.mock("../../../utils/harness/harness-box.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../utils/harness/harness-box.js")
    >();
  return {
    ...actual,
    acquireHarnessBox: (options: any) =>
      actual.acquireHarnessBox(
        harnessBoxOptionsOverride.current?.(options) ?? options,
      ),
  };
});
// A stubbed box has no attachments to seed; pass-through otherwise.
const seedAttachmentsOverride = vi.hoisted(() => ({
  current: undefined as (() => Promise<{ note: null }>) | undefined,
}));
vi.mock(
  "../../../utils/computers/eval-attachments-seed.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../utils/computers/eval-attachments-seed.js")
      >();
    return {
      ...actual,
      seedEvalCaseAttachments: (
        ...args: Parameters<typeof actual.seedEvalCaseAttachments>
      ) =>
        seedAttachmentsOverride.current?.() ??
        actual.seedEvalCaseAttachments(...args),
    };
  },
);
// Pass-through spies on which box each consumer of a paired run was handed.
const boxSpies = vi.hoisted(() => ({
  resolveHostTools: vi.fn(),
  buildEvalBashTool: vi.fn(),
  peekPageTools: vi.fn(async () => undefined),
  buildHostedStepHandlers: vi.fn(),
  buildLocalStepHandlers: vi.fn(),
}));
vi.mock("../step-handlers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../step-handlers")>();
  return {
    ...actual,
    buildHostedStepHandlers: (
      ...args: Parameters<typeof actual.buildHostedStepHandlers>
    ) => {
      boxSpies.buildHostedStepHandlers(...args);
      return actual.buildHostedStepHandlers(...args);
    },
    buildLocalStepHandlers: (
      ...args: Parameters<typeof actual.buildLocalStepHandlers>
    ) => {
      boxSpies.buildLocalStepHandlers(...args);
      return actual.buildLocalStepHandlers(...args);
    },
  };
});
vi.mock("../../../utils/built-in-tools/registry.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../utils/built-in-tools/registry.js")
    >();
  return {
    ...actual,
    resolveHostTools: (
      ...args: Parameters<typeof actual.resolveHostTools>
    ) => {
      boxSpies.resolveHostTools(...args);
      return actual.resolveHostTools(...args);
    },
  };
});
vi.mock(
  "../../../utils/built-in-tools/sandbox-bash.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../utils/built-in-tools/sandbox-bash.js")
      >();
    return {
      ...actual,
      buildEvalBashTool: (
        ...args: Parameters<typeof actual.buildEvalBashTool>
      ) => {
        boxSpies.buildEvalBashTool(...args);
        return actual.buildEvalBashTool(...args);
      },
    };
  },
);
const ensureSessionSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/built-in-tools/browser.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/built-in-tools/browser.js")
  >()),
  ensureHostedConversationSession: (args: unknown) => ensureSessionSpy(args),
}));
vi.mock("../../browserd/page-tools-peek.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../browserd/page-tools-peek.js")>()),
  peekPageToolsForChatTurn: (...args: unknown[]) =>
    boxSpies.peekPageTools(...(args as [])),
}));
vi.mock(
  "../../../utils/secrets/browser-secrets.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../utils/secrets/browser-secrets.js")
    >()),
    resolveBrowserSecrets: async () => [],
  }),
);
import {
  isRunDeletedError,
  runEvalSuiteWithAiSdk,
} from "../../evals-runner.js";
import { ConvexError } from "convex/values";

import {
  EXECUTION_BUDGET_DEFAULTS,
  resolveExecutionBudgetsForSurface,
  type ExecutionBudgetResolution,
} from "@mcpjam/sdk/contract";
import { defaultEvalExecutionBudgets } from "../../evals-runner.js";
import { EVAL_SANDBOX_CAPACITY_POLICY } from "../../../utils/run-supervisor/capacity-retry.js";
import { PLAYGROUND_CAPACITY_POLICY } from "../../../utils/run-supervisor/capacity-retry.js";
import { provisionEvalSandbox } from "../../../utils/computers/control-plane-client.js";
import { evalIterationChatSessionId } from "../../../utils/snapshot-upload-target.js";

/**
 * The eval runner's end of the execution-budget contract.
 *
 * `runIterationUnderBudget` — the clock itself — is pinned in
 * `evals-runner.test.ts`. What is pinned HERE is everything around it: that
 * the runner's idea of a default is the contract's idea of a default, that the
 * sandbox path waits on a queue instead of failing the iteration on it, and
 * that the eval policy is deliberately not the Playground's.
 */

/** The platform-default eval resolution, unwrapped. Never a violation. */
function resolvedEvalDefaults() {
  const resolution: ExecutionBudgetResolution =
    resolveExecutionBudgetsForSurface({ surface: "evals" });
  if (!resolution.ok) {
    throw new Error(
      `the platform defaults must resolve: ${JSON.stringify(resolution.violations)}`,
    );
  }
  return resolution.resolved;
}

describe("defaultEvalExecutionBudgets", () => {
  it("is the contract's resolved defaults, not a second copy of the numbers", () => {
    // The runner uses this whenever a run launched before the backend froze
    // budgets into its snapshot — which today is every run. If it drifted from
    // the contract, the ceiling checks, the settings UI and the actual clocks
    // would each be enforcing a different set of numbers.
    expect(defaultEvalExecutionBudgets()).toEqual(resolvedEvalDefaults());
  });

  it("reports every field as coming from the default rung", () => {
    // Provenance matters for the settings surface: a field nobody authored has
    // to render as inherited, not as a choice someone made.
    const { sources } = resolvedEvalDefaults();
    for (const [field, source] of Object.entries(sources)) {
      expect(source, `${field} should be defaulted`).toBe("default");
    }
  });

  it("uses the eval unit clock, never the swarm one", () => {
    // `unitTimeoutMs` is the RESOLVED spelling of two different authored
    // fields — `iterationTimeoutMs` here, `sessionTimeoutMs` for swarms — and
    // the two surfaces do not share a number.
    const budgets = defaultEvalExecutionBudgets();
    expect(budgets.unitTimeoutMs).toBe(
      EXECUTION_BUDGET_DEFAULTS.evals.unitTimeoutMs,
    );
    expect(budgets.unitTimeoutMs).not.toBe(
      EXECUTION_BUDGET_DEFAULTS.swarms.unitTimeoutMs,
    );
  });

  it("leaves room for several turns inside one iteration", () => {
    // Not arithmetic for its own sake: a turn budget at or above the iteration
    // budget makes the iteration clock unreachable, and every timeout would be
    // attributed to the wrong layer.
    const budgets = defaultEvalExecutionBudgets();
    expect(budgets.turnTimeoutMs).toBeLessThan(budgets.unitTimeoutMs);
    expect(budgets.unitTimeoutMs).toBeLessThan(budgets.runTimeoutMs);
  });
});

describe("EVAL_SANDBOX_CAPACITY_POLICY", () => {
  it("fits inside one iteration's default budget", () => {
    // This wait is spent INSIDE the iteration clock. A capacity ceiling at or
    // above it would let a queue consume the whole iteration and leave nothing
    // for the work it was queued for.
    expect(EVAL_SANDBOX_CAPACITY_POLICY.totalBudgetMs).toBeLessThan(
      defaultEvalExecutionBudgets().unitTimeoutMs,
    );
  });

  it("jitters, unlike the Playground policy", () => {
    // A suite launches its iterations together. Without jitter a full pool is
    // re-polled by all of them on the same tick — the thundering herd one
    // waiting Playground user cannot produce.
    expect(EVAL_SANDBOX_CAPACITY_POLICY.jitter).toBeTypeOf("function");
    expect(PLAYGROUND_CAPACITY_POLICY).not.toHaveProperty("jitter");
  });

  it("caps attempts, and waits less than the Playground does", () => {
    expect(EVAL_SANDBOX_CAPACITY_POLICY.maxAttempts).toBeGreaterThan(1);
    expect(EVAL_SANDBOX_CAPACITY_POLICY.totalBudgetMs).toBeLessThan(
      PLAYGROUND_CAPACITY_POLICY.totalBudgetMs,
    );
  });
});

describe("provisionEvalSandbox — capacity", () => {
  const realFetch = global.fetch;
  let previousConvexHttpUrl: string | undefined;
  let requests: number;
  let respond: () => Response;

  beforeEach(() => {
    previousConvexHttpUrl = process.env.CONVEX_HTTP_URL;
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    requests = 0;
    respond = () => new Response("{}", { status: 200 });
    global.fetch = vi.fn(async () => {
      requests += 1;
      return respond();
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    if (previousConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = previousConvexHttpUrl;
    }
    global.fetch = realFetch;
    vi.restoreAllMocks();
  });

  const args = { bearer: "token", runId: "r1", iterationId: "i1" };

  it("returns a successful provision on the first attempt", async () => {
    respond = () =>
      new Response(JSON.stringify({ sandboxId: "s1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await expect(provisionEvalSandbox(args)).resolves.toMatchObject({
      ok: true,
    });
    expect(requests).toBe(1);
  });

  it("names the run first, and the iteration alone for a single-case run", async () => {
    const bodies: unknown[] = [];
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ sandboxId: "s1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    await provisionEvalSandbox(args);
    await provisionEvalSandbox({ bearer: "token", iterationId: "i9" });
    // A suite-run body is unchanged on the wire, key order included.
    expect(JSON.stringify(bodies[0])).toBe(
      JSON.stringify({ runId: "r1", iterationId: "i1" }),
    );
    expect(bodies[1]).toEqual({ iterationId: "i9" });
  });

  it("hands back a non-capacity refusal immediately, without retrying", async () => {
    // A 409 is an ANSWER — no image pinned, attempt not running. Waiting on it
    // buys nothing and spends the iteration's clock.
    respond = () =>
      new Response(JSON.stringify({ error: "no image", code: "no_image" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    await expect(provisionEvalSandbox(args)).resolves.toMatchObject({
      ok: false,
      status: 409,
    });
    expect(requests).toBe(1);
  });

  it("waits out a 503 at_capacity and succeeds on the retry", async () => {
    // The whole point of the loop: a full pool is a QUEUE, not a verdict.
    // Before this, a suite that happened to launch while the pool was
    // saturated recorded genuine failures, and a capacity blip read as a
    // quality regression on the run's chart.
    //
    // Fake timers because the real first wait is 15 seconds; the assertion is
    // that the SECOND attempt happens at all, and only after a wait.
    vi.useFakeTimers();
    try {
      respond = () =>
        requests === 1
          ? new Response(
              JSON.stringify({ error: "full", code: "at_capacity" }),
              {
                status: 503,
                headers: { "content-type": "application/json" },
              },
            )
          : new Response(JSON.stringify({ sandboxId: "s1" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });

      const pending = provisionEvalSandbox(args);
      // Let the first attempt settle, then confirm the loop is WAITING rather
      // than having already given up or already re-fired.
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toBe(1);

      await vi.advanceTimersByTimeAsync(
        EVAL_SANDBOX_CAPACITY_POLICY.maxDelayMs,
      );
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(requests).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up in real time when a 503 outlives the budget, keeping the control plane's own words", async () => {
    // The whole point of the retry: a full pool is a QUEUE, not a verdict.
    // Before this, a suite that happened to launch while the pool was
    // saturated recorded genuine failures, and a capacity blip read as a
    // quality regression on the run's chart.
    //
    // Asserted through a budget too small for the first WAIT to fit, so the
    // loop reaches its terminal in real time rather than the test waiting out
    // a real backoff. A second is the right size: far under the 7.5s floor on
    // that first wait, and far over what one mocked attempt costs. A budget of
    // a millisecond also stops in real time, but it can expire before the
    // first attempt is even made on a loaded runner — and then there is no
    // control-plane result to relay, so the assertion below fails on a
    // fallback this test is not about.
    respond = () =>
      new Response(
        JSON.stringify({
          error: "full",
          code: "at_capacity",
          resource: "desktops",
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    const result = await provisionEvalSandbox({ ...args, timeoutMs: 1_000 });
    // The control plane's OWN refusal is relayed — its status, its code, its
    // `resource` — rather than a message this layer invented about a failure
    // it only passed along.
    expect(result).toMatchObject({
      ok: false,
      status: 503,
      code: "at_capacity",
      resource: "desktops",
    });
    // It really did try, and really did stop — and with this budget the count
    // is EXACT, not a range: one attempt fits, and the 7.5s floor on the wait
    // that would precede a second one does not. A range here would pass just
    // as happily if the budget stopped being enforced before the retry.
    expect(requests).toBe(1);
  });
});

describe.each(["local", "hosted"] as const)(
  "%s iteration lifecycle",
  (runner) => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.clearAllMocks();
    });

    async function startRun(
      options: {
        killSwitch?: boolean;
        runDeadline?: boolean;
        turnTimeout?: boolean;
        capacity?: boolean;
        cancelOnGrant?: boolean;
        slowQueueClear?: boolean;
        capacityAbort?: boolean;
        modelFree?: boolean;
        attemptId?: string;
        attemptIdForIteration?: (iterationId: string) => string | undefined;
        activeAttemptId?: string;
        replacementVerdictOnStaleWrite?: boolean;
        cancel?: boolean;
      } = {},
    ) {
      vi.useFakeTimers();
      vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
      vi.stubEnv(
        "MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT",
        options.killSwitch ? "0" : "1",
      );
      const model = runner === "local" ? "gpt-4-turbo" : "gpt-5-mini";
      const snapshot = {
        title: "Case",
        query: "Hello",
        model,
        provider: "openai",
      };
      const rows = Array.from({ length: 3 }, (_, index) => ({
        _id: `iter-${index + 1}`,
        testCaseId: "case-1",
        iterationNumber: index + 1,
        // The backend files a case with no prompt under a display-only
        // sentinel model, whatever model the runner's config carries.
        testCaseSnapshot: options.modelFree
          ? {
              title: "Case",
              query: "",
              model: "widget-probe",
              provider: "none",
            }
          : snapshot,
        status: "pending",
        result: "pending",
      })) as Array<Record<string, any>>;
      const abortController = new AbortController();
      const recorder = {
        executionAttemptIdFor: vi.fn(
          (iterationId: string) =>
            options.attemptIdForIteration?.(iterationId) ?? options.attemptId,
        ),
        startIteration: vi.fn(
          async ({ iterationNumber }) => rows[iterationNumber - 1]._id,
        ),
        beginExecutionAttempt: vi.fn(async () => {}),
        finishIteration: vi.fn(async (args) =>
          Object.assign(
            rows.find((row) => row._id === args.iterationId)!,
            args,
          ),
        ),
        finalize: vi.fn(async () => {}),
      };
      const convexClient = {
        query: vi.fn(async (name) =>
          name === "testSuites:getTestSuiteRunDetails"
            ? { iterations: rows }
            : { status: options.capacity && abortController.signal.aborted ? "cancelled" : "running" },
        ),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async (ref, args) => {
          const name = getFunctionName(ref);
          const lifecycleWrite =
            name === "testSuites:updateTestIteration" &&
            (args.status === "timed_out" || args.status === "cancelled");
          const row = rows.find((candidate) => candidate._id === args.iterationId)!;
          if (
            options.replacementVerdictOnStaleWrite &&
            options.activeAttemptId &&
            lifecycleWrite &&
            args.attemptId !== options.activeAttemptId
          ) {
            Object.assign(row, { status: "completed", result: "passed" });
          }
          if (
            options.activeAttemptId &&
            lifecycleWrite &&
            args.attemptId &&
            args.attemptId !== options.activeAttemptId
          ) {
            throw new Error("stale execution attempt");
          }
          if (name === "testSuites:updateTestIteration")
            Object.assign(row, args);
          if (options.slowQueueClear && args.metadata?.waitingForSandbox === false)
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }),
      };
      const manager = {
        getToolsForAiSdk: vi.fn(async () => ({})),
        listTools: vi.fn(async () => ({ tools: [] })),
        getAllToolAnnotations: vi.fn(() => ({})),
        hasCachedToolAnnotations: vi.fn(() => true),
        getConnectionStatus: vi.fn(() => "connected"),
        listServers: vi.fn(() => ["srv-1"]),
        getAllToolsMetadata: vi.fn(() => ({})),
        executeTool: vi.fn(),
      };
      let calls = 0;
      executeStepsMock.mockImplementation(async ({ isAborted }) => {
        calls += 1;
        if (options.cancel) {
          abortController.abort(new Error("cancelled by test"));
          return { cancelled: true };
        }
        if (calls === 2) {
          // The engine cooperates by returning cancellation, not by throwing.
          await new Promise<void>((resolve) => {
            const tick = setInterval(() => {
              if (isAborted()) {
                clearInterval(tick);
                resolve();
              }
            }, 1);
          });
          return { cancelled: true };
        }
        return {};
      });
      if (options.turnTimeout) {
        const actual =
          await vi.importActual<typeof import("../step-executor")>(
            "../step-executor",
          );
        executeStepsMock.mockImplementation(actual.executeSteps);
        const waitForAbort = (signal: AbortSignal) =>
          new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        streamTextMock.mockImplementation(({ abortSignal }) => ({
          consumeStream: () => waitForAbort(abortSignal),
          response: Promise.resolve({ messages: [] }),
          responseMessages: Promise.resolve([]),
          steps: Promise.resolve([]),
          totalUsage: Promise.resolve({}),
          finishReason: Promise.resolve("stop"),
        }));
        assistantTurnMock.mockImplementation(async ({ abortSignal }) => {
          await waitForAbort(abortSignal);
          return {};
        });
      }
      if (options.capacity || options.capacityAbort) {
        vi.stubEnv("E2B_API_KEY", "test-key");
        vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
        vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
        vi.stubGlobal(
          "fetch",
          vi.fn(
            async () =>
              new Response(
                JSON.stringify({ error: "full", code: "at_capacity" }),
                {
                  status: 503,
                  headers: { "content-type": "application/json" },
                },
              ),
          ),
        );
      }
      const releases: string[] = [];
      if (options.cancelOnGrant) {
        let refused = false;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          if (url.endsWith("/release")) {
            releases.push(JSON.parse(String(init.body)).sandboxRowId);
            return Response.json({});
          }
          if (options.slowQueueClear && !refused) {
            refused = true;
            return Response.json({ error: "full", code: "at_capacity" }, { status: 503 });
          }
          abortController.abort();
          return Response.json({
            sandboxId: "box", sandboxRowId: "row",
            browser: { sandboxId: "browser", sandboxRowId: "paired", runtimeKind: "desktop-browser" },
          });
        });
      }
      if (options.capacityAbort) {
        vi.stubGlobal(
          "fetch",
          vi.fn(
            (_url, init) =>
              new Promise((_resolve, reject) => {
                init.signal.addEventListener(
                  "abort",
                  () => reject(init.signal.reason),
                  { once: true },
                );
              }),
          ),
        );
      }
      const pending = runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: "run-1",
        recorder,
        config: {
          tests: [
            {
              ...snapshot,
              runs: 3,
              testCaseId: "case-1",
              expectedToolCalls: [],
              promptTurns: [
                options.modelFree
                  ? {
                      id: "turn-1",
                      prompt: "",
                      expectedToolCalls: [],
                      pinnedToolCall: {
                        serverName: "srv-1",
                        toolName: "show_map",
                        arguments: {},
                      },
                    }
                  : { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
            },
          ],
          environment: {
            servers: ["srv-1"],
            ...(options.capacity || options.capacityAbort
              ? { computerEnvironmentId: "env-1" }
              : {}),
          },
        },
        modelApiKeys: { openai: "sk-test" },
        convexClient,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        abortSignal: options.cancel ? abortController.signal : undefined,
        mcpClientManager: manager,
        executionBudgets: {
          ...defaultEvalExecutionBudgets(),
          turnTimeoutMs: options.turnTimeout ? 20 : 1000,
          unitTimeoutMs: 100,
          runTimeoutMs: options.runDeadline
            ? 50
            : options.capacityAbort || options.cancelOnGrant || (options.capacity && options.cancel)
              ? 120_000
              : 1000,
        },
      } as any);
      if (options.cancel && options.capacity) {
        await vi.advanceTimersByTimeAsync(500);
        expect(rows[0].metadata.waitingForSandbox).toBe(true);
        abortController.abort(new Error("Run cancelled by user"));
      }
      await vi.advanceTimersByTimeAsync(
        options.capacity ? 30 * 60_000 + 150 : options.capacityAbort ? 91_000 : 150,
      );
      await pending;
      return { rows, recorder, convexClient, releases };
    }

    // Each iteration's plan, keyed by its own row, reaches the handlers that
    // drive its turns; with the switch off there is none. Here a prompted case
    // runs on the hosted runner whatever its model, and a case with no prompt
    // on the local one.
    it.each([true, false])(
      "hands each iteration's trace context plan to its step handlers (switch on: %s)",
      async (enabled) => {
        if (enabled) vi.stubEnv("MCPJAM_TRACE_CONTEXT_ENABLED", "1");
        await startRun({ modelFree: runner === "local" });
        const build =
          runner === "local"
            ? boxSpies.buildLocalStepHandlers
            : boxSpies.buildHostedStepHandlers;
        // Iterations run concurrently, so compare in a stable order.
        const sorted = (plans: unknown[]) =>
          plans.map((plan) => JSON.stringify(plan ?? null)).sort();
        const plans = build.mock.calls.map(
          ([options]) =>
            (options as { toolTraceContext?: unknown }).toolTraceContext,
        );
        expect(sorted(plans)).toEqual(
          sorted(
            ["iter-1", "iter-2", "iter-3"].map((id) =>
              enabled
                ? {
                    chatSessionId: evalIterationChatSessionId(id),
                    scheme: "position",
                  }
                : undefined,
            ),
          ),
        );
      },
    );

    it("persists the turn clock before the iteration budget expires", async () => {
      const { rows } = await startRun({ turnTimeout: true });
      for (const row of rows) {
        expect(row.status).toBe("completed");
        expect(row.metadata.timeout).toMatchObject({
          clock: "turn",
          budgetMs: 20,
          elapsedMs: 20,
        });
      }
    });

    it.each([false, true])("records cancellation on grant and releases both boxes (slow queue clear: %s)", async (slowQueueClear) => {
      const { rows, releases, convexClient } = await startRun({ capacity: true, cancelOnGrant: true, slowQueueClear });
      if (slowQueueClear) expect(convexClient.action).toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ metadata: { waitingForSandbox: false } }),
      );
      expect(rows[0].status).toBe("cancelled");
      expect(releases).toEqual(expect.arrayContaining(["row", "paired"]));
    });

    it("records cancellation, never setup failure, during sandbox backoff", async () => {
      const { rows, convexClient } = await startRun({ capacity: true, cancel: true });
      expect(rows[0].status).toBe("cancelled");
      expect(convexClient.action.mock.calls).not.toContainEqual([
        expect.anything(),
        expect.objectContaining({ status: "setup_failed" }),
      ]);
    });

    it("keeps the run deadline live when every case waits for its first box", async () => {
      const { rows, recorder } = await startRun({ capacity: true });
      expect(recorder.finalize).toHaveBeenCalledWith(
        expect.objectContaining({ status: "timed_out", stopReason: "run_timeout" }),
      );
      expect(rows.map((row) => row.status)).not.toContain("setup_failed");
    });

    it("bounds a stalled provision request separately from iteration time", async () => {
      const { rows } = await startRun({ capacityAbort: true });
      for (const row of rows) {
        expect(row.status).toBe("setup_failed");
        expect(row.metadata.timeout).toBeUndefined();
      }
    });

    it("forwards the admitted attempt after resolving a delayed timeout row", async () => {
      const attemptIdForIteration = vi.fn((iterationId: string) =>
        iterationId === "iter-2" ? "attempt-current" : undefined,
      );
      const { convexClient } = await startRun({
        attemptIdForIteration,
      });
      const timeoutWrites = convexClient.action.mock.calls.filter(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown>).status === "timed_out",
      );
      expect(timeoutWrites).toEqual(
        expect.arrayContaining([
          expect.arrayContaining([
            "testSuites:updateTestIteration",
            expect.objectContaining({
              iterationId: "iter-2",
              attemptId: "attempt-current",
            }),
          ]),
        ]),
      );
      expect(attemptIdForIteration).toHaveBeenCalledWith("iter-2");
    });

    it("keeps an old deadline callback from replacing the new verdict", async () => {
      const attemptIdForIteration = vi.fn((iterationId: string) =>
        iterationId === "iter-2" ? "attempt-old" : "attempt-current",
      );
      const { convexClient, rows } = await startRun({
        attemptIdForIteration,
        activeAttemptId: "attempt-current",
        replacementVerdictOnStaleWrite: true,
      });
      const timeoutWrite = convexClient.action.mock.calls.find(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown>).status === "timed_out" &&
          (call[1] as Record<string, unknown>).iterationId === "iter-2",
      );
      expect(rows[1]).toMatchObject({ status: "completed", result: "passed" });
      expect(timeoutWrite?.[1]).toMatchObject({ attemptId: "attempt-old" });
      expect(attemptIdForIteration).toHaveBeenCalledWith("iter-2");
    });

    it("rejects a stale cancellation without replacing the new verdict", async () => {
      const attemptIdForIteration = vi.fn(() => "attempt-old");
      const { convexClient, rows } = await startRun({
        cancel: true,
        attemptIdForIteration,
        activeAttemptId: "attempt-current",
        replacementVerdictOnStaleWrite: true,
      });
      const cancelWrites = convexClient.action.mock.calls.filter(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown>).status === "cancelled",
      );

      expect(rows[0]).toMatchObject({ status: "completed", result: "passed" });
      expect(cancelWrites).toEqual(
        expect.arrayContaining([
          expect.arrayContaining([
            "testSuites:updateTestIteration",
            expect.objectContaining({ attemptId: "attempt-old" }),
          ]),
        ]),
      );
      expect(attemptIdForIteration).toHaveBeenCalledWith("iter-1");
    });

    it("fences cancellation writes and leaves unversioned rows unversioned", async () => {
      const attemptIdForIteration = vi.fn(() => "attempt-current");
      const { convexClient } = await startRun({
        cancel: true,
        attemptIdForIteration,
      });
      const cancelWrite = convexClient.action.mock.calls.find(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown>).status === "cancelled",
      );
      expect(cancelWrite?.[1]).toMatchObject({
        attemptId: "attempt-current",
        status: "cancelled",
      });

      const legacyRun = await startRun();
      const legacyTimeout = legacyRun.convexClient.action.mock.calls.find(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown>).status === "timed_out",
      );
      expect(legacyTimeout?.[1]).not.toHaveProperty("attemptId");
    });

    it("isolates iteration 2 and completes iterations 1 and 3", async () => {
      const { rows, recorder } = await startRun();
      expect(rows.map((row) => row.status)).toEqual([
        "completed",
        "timed_out",
        "completed",
      ]);
      expect(rows[1].metadata.timeout.clock).toBe("iteration");
      expect(recorder.finalize).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "completed",
          summary: expect.any(Object),
        }),
      );
    });

    it("times out the row of a case with no prompt, whose snapshot carries the sentinel model", async () => {
      const { rows } = await startRun({ modelFree: true });
      expect(rows.map((row) => row.status)).toEqual([
        "completed",
        "timed_out",
        "completed",
      ]);
      expect(rows[1].metadata.stopReason).toBe("iteration_timeout");
    });

    it("restores abort-the-run behavior under the compatibility switch", async () => {
      const { recorder, convexClient } = await startRun({
        killSwitch: true,
        attemptId: "attempt-compat",
      });
      expect(recorder.finalize).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "timed_out",
          stopReason: "iteration_timeout",
        }),
      );
      expect(
        convexClient.action.mock.calls.some(
          (call) =>
            call[0] === "testSuites:updateTestIteration" &&
            (call[1] as Record<string, unknown>).status === "timed_out" &&
            (call[1] as Record<string, unknown>).attemptId ===
              "attempt-compat",
        ),
      ).toBe(true);
    });

    it("keeps completed evidence and finalizes the run deadline for the backend sweep", async () => {
      const { rows, recorder } = await startRun({ runDeadline: true });
      expect(rows[0].status).toBe("completed");
      expect(recorder.finalize).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "timed_out",
          stopReason: "run_timeout",
        }),
      );
    });
  },
);

describe("hosted iteration box heartbeat", () => {
  afterEach(() => {
    harnessBoxOptionsOverride.current = undefined;
    seedAttachmentsOverride.current = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /**
   * One hosted iteration on a pinned computer, with the box stubbed so only
   * its heartbeat and release are observed. `turn` decides how the agent run
   * ends.
   */
  async function runOnBox(turn: "hangs" | "throws") {
    vi.useFakeTimers();
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
    vi.stubEnv("MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT", "1");
    vi.stubEnv("E2B_API_KEY", "test-key");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
    const touch = vi.fn(async () => "touched" as const);
    const release = vi.fn(async () => {});
    harnessBoxOptionsOverride.current = (options) => ({
      ...options,
      provision: async () => ({
        ok: true as const,
        box: { sandboxRowId: "row-1", sandboxId: "sbx-1" },
      }),
      release,
      touch,
    });
    seedAttachmentsOverride.current = async () => ({ note: null });
    executeStepsMock.mockImplementation(() =>
      turn === "hangs"
        ? // Ignores its abort: the iteration is abandoned after the grace.
          new Promise(() => {})
        : Promise.reject(new Error("engine blew up")),
    );
    const snapshot = {
      title: "Case",
      query: "Hello",
      model: "gpt-5-mini",
      provider: "openai",
    };
    const row: Record<string, any> = {
      _id: "iter-1",
      testCaseId: "case-1",
      iterationNumber: 1,
      testCaseSnapshot: snapshot,
      status: "pending",
      result: "pending",
    };
    const pending = runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-1",
      recorder: {
        startIteration: vi.fn(async () => row._id),
        beginExecutionAttempt: vi.fn(async () => {}),
        finishIteration: vi.fn(async (args) => Object.assign(row, args)),
        finalize: vi.fn(async () => {}),
      },
      config: {
        tests: [
          {
            ...snapshot,
            runs: 1,
            testCaseId: "case-1",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
          },
        ],
        environment: { servers: ["srv-1"], computerEnvironmentId: "env-1" },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: {
        query: vi.fn(async (name) =>
          name === "testSuites:getTestSuiteRunDetails"
            ? { iterations: [row] }
            : { status: "running" },
        ),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async (name, args) => {
          if (name === "testSuites:updateTestIteration")
            Object.assign(row, args);
        }),
      },
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: {
        getToolsForAiSdk: vi.fn(async () => ({})),
        listTools: vi.fn(async () => ({ tools: [] })),
        getAllToolAnnotations: vi.fn(() => ({})),
        hasCachedToolAnnotations: vi.fn(() => true),
        getConnectionStatus: vi.fn(() => "connected"),
        listServers: vi.fn(() => ["srv-1"]),
        getAllToolsMetadata: vi.fn(() => ({})),
        executeTool: vi.fn(),
      },
      executionBudgets: {
        ...defaultEvalExecutionBudgets(),
        unitTimeoutMs: 100,
        runTimeoutMs: 10 * 60_000,
      },
    } as any);
    // Past the iteration budget AND its 30s unwind grace.
    await vi.advanceTimersByTimeAsync(31_000);
    await pending;
    return { row, touch, release };
  }

  it("an iteration abandoned past its grace stops beating, though nothing releases its box", async () => {
    const { row, touch, release } = await runOnBox("hangs");
    // The agent run started on the box and never came back.
    expect(executeStepsMock).toHaveBeenCalledTimes(1);
    expect(row.status).toBe("timed_out");
    // Several beats' worth of the eval scope's TTL: an abandoned holder used
    // to touch forever, keeping the box live until the backend's ceiling.
    await vi.advanceTimersByTimeAsync(2 * 30 * 60_000);
    expect(touch).not.toHaveBeenCalled();
    // The abort is not a teardown; the idle reaper takes the box.
    expect(release).not.toHaveBeenCalled();
  });

  it("an iteration whose turn throws releases its box and stops beating", async () => {
    const { touch, release } = await runOnBox("throws");
    expect(release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * 30 * 60_000);
    expect(touch).not.toHaveBeenCalled();
  });
});

describe("hosted iteration on a pinned box with a paired desktop", () => {
  afterEach(() => {
    harnessBoxOptionsOverride.current = undefined;
    seedAttachmentsOverride.current = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /**
   * One suite iteration that pins an image AND declares a browser. The
   * control plane answers with the pinned terminal box and the desktop it
   * paired with it; `answer` lets a test drop the desktop instead.
   */
  async function runPaired(
    answer: "paired" | "terminal-only" = "paired",
    harness?: string,
    environmentPage?: { startUrl: string },
  ) {
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
    vi.stubEnv("MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT", "1");
    vi.stubEnv("E2B_API_KEY", "test-key");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
    // The runner's own provision call reaches the control plane; only the
    // wire is stubbed, so the request body is what the runner really sends.
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        if (!String(url).endsWith("/evals/sandbox/provision")) return json({});
        bodies.push(JSON.parse(String(init?.body)));
        return json({
          sandboxId: "sbx-pinned",
          sandboxRowId: "row-pinned",
          runtimeKind: "terminal",
          workdir: "/workspace",
          ...(answer === "paired"
            ? {
                browser: {
                  sandboxId: "sbx-desktop",
                  sandboxRowId: "row-desktop",
                  runtimeKind: "desktop-browser",
                },
              }
            : {}),
        });
      }),
    );
    const release = vi.fn(async () => {});
    harnessBoxOptionsOverride.current = (options) => ({
      ...options,
      release,
      touch: vi.fn(async () => "touched" as const),
    });
    seedAttachmentsOverride.current = async () => ({ note: null });
    executeStepsMock.mockImplementation(async () => ({}));
    const snapshot = {
      title: "Case",
      query: "Hello",
      model: "gpt-5-mini",
      provider: "openai",
    };
    const row: Record<string, any> = {
      _id: "iter-1",
      testCaseId: "case-1",
      iterationNumber: 1,
      testCaseSnapshot: snapshot,
      status: "pending",
      result: "pending",
    };
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-1",
      recorder: {
        startIteration: vi.fn(async () => row._id),
        beginExecutionAttempt: vi.fn(async () => {}),
        executionAttemptIdFor: (iterationId: string) => `attempt-${iterationId}`,
        hostConfigIdFor: () => "host-1",
        finishIteration: vi.fn(async (args) => Object.assign(row, args)),
        finalize: vi.fn(async () => {}),
      },
      config: {
        tests: [
          {
            ...snapshot,
            runs: 1,
            testCaseId: "case-1",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
          },
        ],
        environment: { servers: ["srv-1"], computerEnvironmentId: "env-1" },
      },
      suiteHostConfig: {
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
        ...(harness ? { harness } : {}),
      },
      orgModelConfigTarget: { projectId: "project-1" },
      modelApiKeys: { openai: "sk-test" },
      convexClient: {
        query: vi.fn(async (name) =>
          name === "testSuites:getTestSuiteRunDetails"
            ? { iterations: [row] }
            : { status: "running" },
        ),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async (name, args) => {
          if (name === "testSuites:updateTestIteration")
            Object.assign(row, args);
        }),
      },
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: {
        getToolsForAiSdk: vi.fn(async () => ({})),
        listTools: vi.fn(async () => ({ tools: [] })),
        getAllToolAnnotations: vi.fn(() => ({})),
        hasCachedToolAnnotations: vi.fn(() => true),
        getConnectionStatus: vi.fn(() => "connected"),
        listServers: vi.fn(() => ["srv-1"]),
        getAllToolsMetadata: vi.fn(() => ({})),
        executeTool: vi.fn(),
      },
      executionBudgets: defaultEvalExecutionBudgets(),
      ...(environmentPage ? { environmentPage } : {}),
    } as any);
    return { row, release, bodies };
  }

  it("opens the environment's page on the desktop and hands Browser that session", async () => {
    const sendCommand = vi.fn(async () => ({
      status: "ok",
      result: { ok: true },
    }));
    const handle = { bootId: "boot-1", client: { sendCommand } };
    ensureSessionSpy.mockResolvedValueOnce(handle);
    const { row } = await runPaired("paired", undefined, {
      startUrl: "https://shop.example.com/",
    });
    expect(row.status).toBe("completed");
    expect(ensureSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        logicalSessionId: "iter-1",
        ownerKind: "eval_iteration",
        target: expect.objectContaining({ sandboxRowId: "row-desktop" }),
      }),
    );
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        action: { kind: "navigate", url: "https://shop.example.com/" },
      }),
      "boot-1",
      expect.anything(),
    );
    // Opened BEFORE the one tool read, so the read finds the page's tools.
    expect(sendCommand.mock.invocationCallOrder[0]).toBeLessThan(
      boxSpies.peekPageTools.mock.invocationCallOrder[0]!,
    );
    expect(boxSpies.resolveHostTools.mock.calls[0]?.[1]).toMatchObject({
      browserSessionHandle: handle,
    });
  });

  it("records a page that would not open as a set-up failure", async () => {
    ensureSessionSpy.mockRejectedValueOnce(
      new Error("desktop_not_advertised"),
    );
    const { row, release } = await runPaired("paired", undefined, {
      startUrl: "https://shop.example.com/",
    });
    expect(row.status).toBe("setup_failed");
    expect(String(row.error)).toContain(
      "did not start: desktop_not_advertised",
    );
    expect(String(row.errorDetails)).toContain("start_page_failed");
    expect(release).toHaveBeenCalled();
  });

  it("keeps the shell on the pinned box and Browser on the desktop, and releases both", async () => {
    const { row, release, bodies } = await runPaired();
    expect(bodies).toEqual([
      {
        runId: "run-1",
        iterationId: "iter-1",
        runtimeKind: "desktop-browser",
        pairBrowser: true,
      },
    ]);
    expect(row.status).toBe("completed");
    const ctx = boxSpies.resolveHostTools.mock.calls[0]?.[1];
    expect(ctx).toMatchObject({
      sandboxBinding: { sandboxId: "sbx-pinned", runtimeKind: "terminal" },
      browserSandboxBinding: {
        sandboxRowId: "row-desktop",
        sandboxId: "sbx-desktop",
        runtimeKind: "desktop-browser",
      },
    });
    // The out-of-band shell execs on the pinned image.
    expect(boxSpies.buildEvalBashTool).toHaveBeenCalledWith({
      sandboxId: "sbx-pinned",
    });
    // The page the run's browser shows lives on the desktop.
    expect(boxSpies.peekPageTools).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "row-desktop" }),
    );
    const released = release.mock.calls.map(([sandboxRowId]) => sandboxRowId);
    expect(released.sort()).toEqual(["row-desktop", "row-pinned"]);
  });

  it("runs a harness on the pinned box, never the desktop", async () => {
    const { row } = await runPaired("paired", "claude-code");
    expect(row.error).toBeUndefined();
    expect(
      boxSpies.buildHostedStepHandlers.mock.calls[0]?.[0]
        ?.harnessSandboxBinding,
    ).toEqual({
      sandboxRowId: "row-pinned",
      sandboxId: "sbx-pinned",
      runtimeKind: "terminal",
      workdir: "/workspace",
    });
  });

  it("still fails a desktop request that came back as a lone terminal box", async () => {
    const { row, release } = await runPaired("terminal-only");
    expect(row.status).toBe("setup_failed");
    expect(String(row.error)).toContain("does not support per-run desktop");
    expect(release).toHaveBeenCalledWith("row-pinned");
  });
});

describe("hosted Browser run with shared sandbox capacity", () => {
  afterEach(() => {
    harnessBoxOptionsOverride.current = undefined;
    seedAttachmentsOverride.current = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  async function runBrowserSuite(args: {
    cases: number;
    runsPerCase: number;
    holdMs: number;
    /** The first box's release is lost, so the backend keeps counting it. */
    leakFirstBox?: boolean;
    maxConcurrentCases?: number;
    capacity?: number;
    unavailableMs?: number;
    pinnedLast?: boolean;
    iterationSetup?: string;
    runTimeoutMs?: number;
  }) {
    vi.useFakeTimers();
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
    vi.stubEnv("MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT", "1");
    vi.stubEnv("E2B_API_KEY", "test-key");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
    const capacity = args.capacity ?? 4;
    const availableAt = Date.now() + (args.unavailableMs ?? 0);
    const live = new Set<string>();
    const wire = { booted: 0, refused: 0, peak: 0 };
    let nextBox = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const json = (body: unknown, status = 200, headers = {}) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json", ...headers },
          });
        if (!String(url).endsWith("/evals/sandbox/provision")) return json({});
        if (Date.now() < availableAt || live.size >= capacity) {
          wire.refused++;
          return json(
            {
              error: "No desktop capacity available.",
              code: "at_capacity",
              resource: "desktop",
            },
            503,
            { "retry-after": "30" },
          );
        }
        nextBox++;
        live.add(`row-${nextBox}`);
        wire.booted++;
        wire.peak = Math.max(wire.peak, live.size);
        return json({
          sandboxId: `sbx-${nextBox}`,
          sandboxRowId: `row-${nextBox}`,
          runtimeKind: "desktop-browser",
          workdir: "/home/user",
        });
      }),
    );
    harnessBoxOptionsOverride.current = (options) => ({
      ...options,
      release: async (sandboxRowId: string) => {
        if (args.leakFirstBox && sandboxRowId === "row-1") return;
        live.delete(sandboxRowId);
      },
      touch: vi.fn(async () => "touched" as const),
    });
    seedAttachmentsOverride.current = async () => ({ note: null });
    // Each iteration holds its desktop while its turn runs.
    executeStepsMock.mockImplementation(
      () =>
        new Promise((resolve) => setTimeout(() => resolve({}), args.holdMs)),
    );
    const rows = new Map<string, Record<string, any>>();
    const finalize = vi.fn(async () => {});
    const tests = Array.from({ length: args.cases }, (_, index) => ({
      title: `Case ${index + 1}`,
      query: "Open the page",
      model: "gpt-5-mini",
      provider: "openai",
      runs: args.runsPerCase,
      testCaseId: `case-${index + 1}`,
      expectedToolCalls: [],
      promptTurns: [
        { id: "turn-1", prompt: "Open the page", expectedToolCalls: [] },
      ],
    }));
    if (args.pinnedLast) {
      Object.assign(tests[tests.length - 1], {
        query: "",
        promptTurns: [],
        steps: [
          {
            id: "pinned",
            kind: "toolCall",
            serverName: "srv-1",
            toolName: "search",
            arguments: {},
          },
        ],
      });
    }
    const pending = runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-1",
      recorder: {
        codeGrading: args.iterationSetup
          ? {
              scripts: { iterationSetup: args.iterationSetup },
              codeEvaluators: [],
              grading: {},
            }
          : undefined,
        startIteration: vi.fn(async () => {
          const id = `iter-${rows.size + 1}`;
          rows.set(id, { _id: id, status: "pending", result: "pending" });
          return id;
        }),
        beginExecutionAttempt: vi.fn(async () => {}),
        finishIteration: vi.fn(async (update) =>
          Object.assign(rows.get(update.iterationId) ?? {}, update),
        ),
        finalize,
      },
      config: { tests, environment: { servers: ["srv-1"] } },
      suiteHostConfig: {
        builtInToolIds: ["browser"],
        browserToolPolicy: { mode: "allow_all" },
      },
      orgModelConfigTarget: { projectId: "project-1" },
      modelApiKeys: { openai: "sk-test" },
      convexClient: {
        query: vi.fn(async (name) =>
          name === "testSuites:getTestSuiteRunDetails"
            ? { iterations: [...rows.values()] }
            : { status: "running" },
        ),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async (name, update) => {
          if (name === "testSuites:updateTestIteration")
            Object.assign(rows.get(update.iterationId) ?? {}, update);
        }),
      },
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: {
        getToolsForAiSdk: vi.fn(async () => ({})),
        listTools: vi.fn(async () => ({ tools: [] })),
        getAllToolAnnotations: vi.fn(() => ({})),
        hasCachedToolAnnotations: vi.fn(() => true),
        getConnectionStatus: vi.fn(() => "connected"),
        listServers: vi.fn(() => ["srv-1"]),
        getAllToolsMetadata: vi.fn(() => ({})),
        executeTool: vi.fn(),
      },
      executionBudgets: {
        ...defaultEvalExecutionBudgets(),
        maxConcurrentCases: args.maxConcurrentCases,
        ...(args.runTimeoutMs ? { runTimeoutMs: args.runTimeoutMs } : {}),
      },
    } as any);
    let settled = false;
    void pending.finally(() => {
      settled = true;
    });
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    const setupFailed = [...rows.values()].filter(
      (row) => row.status === "setup_failed",
    );
    return { rows, wire, setupFailed, finalize };
  }

  it("runs a box-free render check while four browser cases wait", async () => {
    const { rows, wire } = await runBrowserSuite({
      cases: 5,
      pinnedLast: true,
      capacity: 0,
      runsPerCase: 1,
      holdMs: 1,
      runTimeoutMs: 60_000,
    });
    expect(wire.booted).toBe(0);
    expect(
      [...rows.values()].filter((row) => row.status === "completed"),
    ).toHaveLength(1);
  });

  it("keeps a pinned case waiting for its first setup box beyond 30 minutes", async () => {
    const { wire } = await runBrowserSuite({
      cases: 1,
      pinnedLast: true,
      iterationSetup: "true",
      capacity: 0,
      runsPerCase: 1,
      holdMs: 1,
      runTimeoutMs: 35 * 60_000,
    });
    expect(wire.refused).toBeGreaterThan(60);
    expect(wire.booted).toBe(0);
  });

  it("starts a browser case after 31 minutes of contention", async () => {
    const { wire, setupFailed, rows } = await runBrowserSuite({
      cases: 1,
      runsPerCase: 1,
      holdMs: 1000,
      unavailableMs: 31 * 60_000,
      runTimeoutMs: 35 * 60_000,
    });
    expect(wire.refused).toBeGreaterThan(60);
    expect(wire.booted).toBe(1);
    expect(setupFailed).toEqual([]);
    expect([...rows.values()].map((row) => row.status)).toEqual(["completed"]);
  });

  it("bounds sandbox starts when Max concurrent cases is omitted", async () => {
    const { wire, setupFailed } = await runBrowserSuite({
      cases: 101,
      capacity: 101,
      runsPerCase: 1,
      holdMs: 1000,
    });
    expect(setupFailed).toEqual([]);
    expect(wire).toEqual({ booted: 101, refused: 0, peak: 4 });
  });

  it("uses Max concurrent cases above four when capacity is available", async () => {
    const { rows, wire, setupFailed } = await runBrowserSuite({
      capacity: 8,
      maxConcurrentCases: 6,
      cases: 8,
      runsPerCase: 4,
      holdMs: 60_000,
    });
    expect(setupFailed.map((row) => row.error)).toEqual([]);
    expect(rows.size).toBe(32);
    expect(wire.booted).toBe(32);
    expect(wire.peak).toBe(6);
    expect(wire.refused).toBe(0);
  });

  it("does not spend a queued case's iteration clock while it waits", async () => {
    // Two waves of 6-minute iterations against a 10-minute iteration clock:
    // a clock started at launch would time the second wave out at 12 minutes.
    const { rows, setupFailed } = await runBrowserSuite({
      cases: 8,
      runsPerCase: 1,
      holdMs: 6 * 60_000,
    });
    expect(setupFailed).toEqual([]);
    expect([...rows.values()].map((row) => row.status)).not.toContain(
      "timed_out",
    );
  });

  it("ends a run out of time with cases still queued, booting no box for them", async () => {
    // The trade-off: three waves of 6-minute iterations against an 8-minute
    // run clock. The third wave never leaves the queue; the run is finalized
    // `timed_out` and the backend's timeout sweep closes those cases' rows.
    const { rows, wire, setupFailed, finalize } = await runBrowserSuite({
      cases: 12,
      maxConcurrentCases: 4,
      runsPerCase: 1,
      holdMs: 6 * 60_000,
      runTimeoutMs: 8 * 60_000,
    });
    expect(finalize).toHaveBeenCalledWith(
      expect.objectContaining({ status: "timed_out" }),
    );
    expect(wire.booted).toBe(8);
    expect(rows.size).toBe(8);
    expect(setupFailed).toEqual([]);
  });

  it("waits past the old retry cap when a released box stays counted", async () => {
    const { rows, wire, setupFailed } = await runBrowserSuite({
      cases: 8,
      runsPerCase: 4,
      holdMs: 60_000,
      leakFirstBox: true,
    });
    expect(rows.size).toBe(32);
    expect(wire.refused).toBeGreaterThan(0);
    expect(wire.peak).toBe(4);
    expect(setupFailed).toHaveLength(0);
    expect(wire.booted).toBe(rows.size);
  });
});

// Deleting a suite (or run) mid-run: the cancellation checker is the only
// thing that stops the whole run. Production masks a plain error as
// "Server Error", so the checker must act on the structured refusal and
// must NOT act on the mask (an outage looks the same).
describe("cancellation checker: deleted run", () => {
  const deleted = () =>
    new ConvexError({
      code: "NOT_FOUND",
      reason: "eval_parent_deleted",
      message: "Suite run not found",
    });
  const masked = () => new Error("[Request ID: abc123] Server Error");

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  async function startHangingRun(options: {
    getRun: (args: Record<string, unknown>) => Promise<unknown>;
    recorderSaysDeleted?: boolean;
  }) {
    vi.useFakeTimers();
    const snapshot = {
      title: "Case",
      query: "Hello",
      model: "gpt-4-turbo",
      provider: "openai",
    };
    const rows = [
      {
        _id: "iter-1",
        testCaseId: "case-1",
        iterationNumber: 1,
        testCaseSnapshot: snapshot,
        status: "pending",
        result: "pending",
      },
    ] as Array<Record<string, any>>;
    const recorder = {
      startIteration: vi.fn(async () => "iter-1"),
      beginExecutionAttempt: vi.fn(async () => {}),
      finishIteration: vi.fn(async () => {}),
      finalize: vi.fn(async () => {}),
      isRunDeleted: vi.fn(() => options.recorderSaysDeleted === true),
    };
    const getRunCalls: Array<Record<string, unknown>> = [];
    const convexClient = {
      query: vi.fn(async (name: string, args: Record<string, unknown>) => {
        if (name === "testSuites:getTestSuiteRunDetails")
          return { iterations: rows };
        if (name === "testSuites:getTestSuiteRun") {
          getRunCalls.push(args);
          // The pre-run check reads the run once before any poll.
          if (getRunCalls.length === 1) return { status: "running" };
          return options.getRun(args);
        }
        return { status: "running" };
      }),
      mutation: vi.fn(async () => ({})),
      action: vi.fn(async () => {}),
    };
    const manager = {
      getToolsForAiSdk: vi.fn(async () => ({})),
      listTools: vi.fn(async () => ({ tools: [] })),
      getAllToolAnnotations: vi.fn(() => ({})),
      hasCachedToolAnnotations: vi.fn(() => true),
      getConnectionStatus: vi.fn(() => "connected"),
      listServers: vi.fn(() => ["srv-1"]),
      getAllToolsMetadata: vi.fn(() => ({})),
      executeTool: vi.fn(),
    };
    // The iteration is still working when the suite is deleted: it only ends
    // when the run is aborted.
    executeStepsMock.mockImplementation(
      async ({ isAborted }: { isAborted: () => boolean }) => {
        await new Promise<void>((resolve) => {
          const tick = setInterval(() => {
            if (isAborted()) {
              clearInterval(tick);
              resolve();
            }
          }, 5);
        });
        return { cancelled: true };
      },
    );
    const pending = runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-1",
      recorder,
      config: {
        tests: [
          {
            ...snapshot,
            runs: 1,
            testCaseId: "case-1",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: manager,
      executionBudgets: {
        ...defaultEvalExecutionBudgets(),
        turnTimeoutMs: 120_000,
        unitTimeoutMs: 120_000,
        runTimeoutMs: 60_000,
      },
    } as any);
    return { pending, recorder, getRunCalls };
  }

  it("stops the run on the structured refusal, naming the suite on the retry", async () => {
    const { pending, recorder, getRunCalls } = await startHangingRun({
      // A backend that can only answer readably when the suite is named.
      getRun: async (args) => {
        throw "suiteId" in args ? deleted() : masked();
      },
    });
    await vi.advanceTimersByTimeAsync(10_100);
    await pending;

    expect(getRunCalls).toContainEqual({ runId: "run-1", suiteId: "suite-1" });
    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "cancelled",
        stopReason: "user_cancelled",
      }),
    );
  });

  it("keeps running on a masked Server Error: an outage must not cancel runs", async () => {
    const { pending, recorder } = await startHangingRun({
      getRun: async () => {
        throw masked();
      },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(recorder.finalize).not.toHaveBeenCalled();

    // Only the run's own deadline ends it.
    await vi.advanceTimersByTimeAsync(31_000);
    await pending;
    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "timed_out",
        stopReason: "run_timeout",
      }),
    );
  });

  it("stops the run when an iteration write already learned the run was deleted", async () => {
    const { pending, recorder } = await startHangingRun({
      getRun: async () => ({ status: "running" }),
      recorderSaysDeleted: true,
    });
    await vi.advanceTimersByTimeAsync(10_100);
    await pending;

    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({ status: "cancelled" }),
    );
  });

  it("recognizes the refusal and the legacy text, never the mask", () => {
    expect(isRunDeletedError(deleted())).toBe(true);
    expect(isRunDeletedError(new Error("Suite run not found"))).toBe(true);
    expect(isRunDeletedError(masked())).toBe(false);
    expect(
      isRunDeletedError(
        new ConvexError({ code: "NOT_FOUND", message: "Project not found" }),
      ),
    ).toBe(true);
  });
});

describe("a hosted write that finishes after Cancel", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("records the stopped row with the write as uncertain, not a finished run", async () => {
    const write = { toolCallId: "c1", toolName: "create_item", serverId: "srv-1" };
    // The turn's write returns and the turn finishes before the worker's next
    // poll: only the read before the verdict can learn the run was cancelled.
    executeStepsMock.mockImplementation(async () => {
      const { acc } = boxSpies.buildHostedStepHandlers.mock.calls.at(-1)![0];
      const turn = acc.iterationCalls.turn();
      turn.call({ ...write, input: {}, stepIndex: 0, promptIndex: 0 });
      turn.result({ toolCallId: "c1", isError: false });
      acc.toolsCalledByPrompt[0] = [
        { toolName: "create_item", arguments: {}, toolCallId: "c1" },
      ];
      runStatus = "cancelled";
      return {};
    });
    let runStatus = "running";
    const snapshot = { title: "Case", query: "Hello", model: "gpt-5-mini", provider: "openai" };
    const row: Record<string, any> = {
      _id: "iter-1",
      testCaseId: "case-1",
      iterationNumber: 1,
      testCaseSnapshot: snapshot,
      status: "pending",
      result: "pending",
    };
    const updates: Array<Record<string, any>> = [];
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-1",
      recorder: {
        startIteration: vi.fn(async () => row._id),
        beginExecutionAttempt: vi.fn(async () => {}),
        executionAttemptIdFor: (iterationId: string) => `attempt-${iterationId}`,
        finishIteration: vi.fn(async (args) => Object.assign(row, args)),
        finalize: vi.fn(async () => {}),
      },
      config: {
        tests: [
          {
            ...snapshot,
            runs: 1,
            testCaseId: "case-1",
            expectedToolCalls: [],
            promptTurns: [{ id: "turn-1", prompt: "Hello", expectedToolCalls: [] }],
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      orgModelConfigTarget: { projectId: "project-1" },
      modelApiKeys: { openai: "sk-test" },
      convexClient: {
        query: vi.fn(async (name) =>
          name === "testSuites:getTestSuiteRunDetails"
            ? { iterations: [row] }
            : { status: runStatus },
        ),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async (name, args) => {
          if (name === "testSuites:updateTestIteration") updates.push(args);
        }),
      },
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: {
        getToolsForAiSdk: vi.fn(async () => ({})),
        listTools: vi.fn(async () => ({ tools: [] })),
        getAllToolAnnotations: vi.fn(() => ({})),
        hasCachedToolAnnotations: vi.fn(() => true),
        getConnectionStatus: vi.fn(() => "connected"),
        listServers: vi.fn(() => ["srv-1"]),
        getAllToolsMetadata: vi.fn(() => ({})),
        executeTool: vi.fn(),
      },
      executionBudgets: defaultEvalExecutionBudgets(),
    } as any);

    expect(row.status).not.toBe("completed");
    expect(updates).toContainEqual(
      expect.objectContaining({
        status: "cancelled",
        actualToolCalls: [
          { toolName: "create_item", arguments: {}, toolCallId: "c1" },
        ],
        metadata: expect.objectContaining({
          uncertainWrites: [write],
        }),
      }),
    );
  });
});

describe("max concurrent cases across one launch", () => {
  afterEach(() => {
    harnessBoxOptionsOverride.current = undefined;
    seedAttachmentsOverride.current = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /** Runs one suite per target at once, as a Run all does, sharing a job key. */
  async function runLaunch(args: {
    targets: number;
    cases: number;
    holdMs: number;
    maxConcurrentCases?: number;
    runTimeoutMs?: number;
    jobKey?: (target: number) => string;
    /** Cancel one target's run this long after launch. */
    cancel?: { target: number; afterMs: number };
    /** Iterations per case; one by default. */
    runs?: number;
    /** A suite that boots no box: a plain model run. */
    noBox?: boolean;
  }) {
    vi.useFakeTimers();
    vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
    vi.stubEnv("MCPJAM_EVAL_ISOLATED_ITERATION_TIMEOUT", "1");
    vi.stubEnv("E2B_API_KEY", "test-key");
    vi.stubEnv("COMPUTERS_TERMINAL_TOKEN_SECRET", "test-secret");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-token");
    let nextBox = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        if (!String(url).endsWith("/evals/sandbox/provision")) return json({});
        nextBox++;
        return json({
          sandboxId: `sbx-${nextBox}`,
          sandboxRowId: `row-${nextBox}`,
          runtimeKind: "desktop-browser",
          workdir: "/home/user",
        });
      }),
    );
    harnessBoxOptionsOverride.current = (options) => ({
      ...options,
      release: async () => {},
      touch: vi.fn(async () => "touched" as const),
    });
    seedAttachmentsOverride.current = async () => ({ note: null });
    const active = { now: 0, peak: 0 };
    const started: string[] = [];
    executeStepsMock.mockImplementation((options: any) => {
      active.now++;
      active.peak = Math.max(active.peak, active.now);
      started.push(String(options?.test?.title ?? options?.testCase?.title ?? ""));
      return new Promise((resolve) =>
        setTimeout(() => {
          active.now--;
          resolve({});
        }, args.holdMs),
      );
    });
    const finalized: Array<Record<string, unknown>> = [];
    const launchedAt = Date.now();
    const rowsByRun: Array<Map<string, Record<string, any>>> = [];
    const runs = Array.from({ length: args.targets }, (_, target) => {
      const rows = new Map<string, Record<string, any>>();
      rowsByRun.push(rows);
      const tests = Array.from({ length: args.cases }, (_, index) => ({
        title: `Target ${target + 1} case ${index + 1}`,
        query: "Open the page",
        model: "gpt-5-mini",
        provider: "openai",
        runs: args.runs ?? 1,
        testCaseId: `case-${index + 1}`,
        expectedToolCalls: [],
        promptTurns: [
          { id: "turn-1", prompt: "Open the page", expectedToolCalls: [] },
        ],
      }));
      return runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: `run-${target + 1}`,
        caseJobKey: args.jobKey?.(target) ?? "project-1:suite-1:group-1",
        recorder: {
          startIteration: vi.fn(async () => {
            const id = `iter-${target}-${rows.size + 1}`;
            rows.set(id, { _id: id, status: "pending", result: "pending" });
            return id;
          }),
          beginExecutionAttempt: vi.fn(async () => {}),
          finishIteration: vi.fn(async (update) =>
            Object.assign(rows.get(update.iterationId) ?? {}, update),
          ),
          finalize: vi.fn(async (update) => {
            finalized.push({ run: target + 1, ...update });
          }),
        },
        config: { tests, environment: { servers: ["srv-1"] } },
        suiteHostConfig: args.noBox
          ? {}
          : {
              builtInToolIds: ["browser"],
              browserToolPolicy: { mode: "allow_all" },
            },
        orgModelConfigTarget: { projectId: "project-1" },
        modelApiKeys: { openai: "sk-test" },
        convexClient: {
          query: vi.fn(async (name) =>
            name === "testSuites:getTestSuiteRunDetails"
              ? { iterations: [...rows.values()] }
              : {
                  status:
                    args.cancel?.target === target &&
                    Date.now() - launchedAt >= args.cancel.afterMs
                      ? "cancelled"
                      : "running",
                },
          ),
          mutation: vi.fn(async () => ({})),
          action: vi.fn(async (name, update) => {
            if (name === "testSuites:updateTestIteration")
              Object.assign(rows.get(update.iterationId) ?? {}, update);
          }),
        },
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: {
          getToolsForAiSdk: vi.fn(async () => ({})),
          listTools: vi.fn(async () => ({ tools: [] })),
          getAllToolAnnotations: vi.fn(() => ({})),
          hasCachedToolAnnotations: vi.fn(() => true),
          getConnectionStatus: vi.fn(() => "connected"),
          listServers: vi.fn(() => ["srv-1"]),
          getAllToolsMetadata: vi.fn(() => ({})),
          executeTool: vi.fn(),
        },
        executionBudgets: {
          ...defaultEvalExecutionBudgets(),
          ...(args.runTimeoutMs ? { runTimeoutMs: args.runTimeoutMs } : {}),
          ...(args.maxConcurrentCases
            ? { maxConcurrentCases: args.maxConcurrentCases }
            : {}),
        },
      } as any);
    });
    let settled = false;
    void Promise.allSettled(runs).finally(() => {
      settled = true;
    });
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(runs);
    return {
      active,
      started,
      finalized,
      startedPerRun: rowsByRun.map((rows) => rows.size),
    };
  }

  it("runs one case at a time across every run of the launch", async () => {
    const { active, started, finalized } = await runLaunch({
      targets: 2,
      cases: 3,
      holdMs: 60_000,
      maxConcurrentCases: 1,
    });
    expect(active.peak).toBe(1);
    expect(started).toHaveLength(6);
    expect(finalized.map((update) => update.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  it("runs a case's iterations one at a time by default", async () => {
    const { active, started } = await runLaunch({ targets: 1, cases: 1, runs: 4, holdMs: 60_000, noBox: true });
    expect(active.peak).toBe(1);
    expect(started).toHaveLength(4);
  });

  it("runs a local case's iterations side by side up to the set limit", async () => {
    vi.stubEnv("MCPJAM_EVAL_ITERATION_CONCURRENCY", "2");
    const { active, started, finalized } = await runLaunch({ targets: 1, cases: 1, runs: 4, holdMs: 60_000, noBox: true });
    expect(active.peak).toBe(2);
    expect(started).toHaveLength(4);
    expect(finalized.map((update) => update.status)).toEqual(["completed"]);
  });

  it("keeps a case that boots a box to one iteration at a time", async () => {
    vi.stubEnv("MCPJAM_EVAL_ITERATION_CONCURRENCY", "2");
    const { active } = await runLaunch({ targets: 1, cases: 1, runs: 3, holdMs: 60_000 });
    expect(active.peak).toBe(1);
  });

  it("keeps separate launches on separate limits", async () => {
    const { active } = await runLaunch({
      targets: 2,
      cases: 3,
      holdMs: 60_000,
      maxConcurrentCases: 1,
      jobKey: (target) => `project-1:suite-1:run-${target + 1}`,
    });
    expect(active.peak).toBe(2);
  });

  it("starts every case at once without a limit", async () => {
    const { active } = await runLaunch({ targets: 2, cases: 3, holdMs: 60_000 });
    expect(active.peak).toBe(6);
  });

  it("never starts a cancelled run's queued cases, and the other run carries on", async () => {
    // Turns go 1, 2, 1, 2...: run 2 is cancelled 90s in, while its first
    // case runs and its other two wait in line.
    const { finalized, startedPerRun } = await runLaunch({
      targets: 2,
      cases: 3,
      holdMs: 60_000,
      maxConcurrentCases: 1,
      cancel: { target: 1, afterMs: 90_000 },
    });
    expect(startedPerRun[1]).toBeLessThan(3);
    expect(startedPerRun[0]).toBe(3);
    const byRun = Object.fromEntries(
      finalized.map((update) => [update.run, update.status]),
    );
    expect(byRun).toEqual({ 1: "completed", 2: "cancelled" });
  });

  it("still times a capped run out while it runs its own cases", async () => {
    // One run, one case at a time: three 60s cases need 3 minutes of its
    // own running time against a 2-minute limit.
    const { finalized } = await runLaunch({
      targets: 1,
      cases: 3,
      holdMs: 60_000,
      maxConcurrentCases: 1,
      runTimeoutMs: 2 * 60_000,
    });
    expect(finalized.map((update) => update.status)).toEqual(["timed_out"]);
  });

  it("does not count time waiting behind the other run toward a run's time limit", async () => {
    // Six 60s cases one at a time take 6 minutes; each run spends only 3 of
    // them running its own cases, inside a 4-minute run time limit.
    const { finalized } = await runLaunch({
      targets: 2,
      cases: 3,
      holdMs: 60_000,
      maxConcurrentCases: 1,
      runTimeoutMs: 4 * 60_000,
    });
    expect(finalized.map((update) => update.status)).toEqual([
      "completed",
      "completed",
    ]);
  });
});
