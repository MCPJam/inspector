/**
 * `runSuiteFile` on a case engine (`mcpjam test` runs the MCPJam app's): what
 * the SDK hands the engine, and how it reads back what the engine recorded.
 * The engine here is a double; the app's own engine is tested in the
 * Inspector (`local-run/__tests__/run-case-locally.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APICallError, generateText } from "ai";
import { scriptedModel } from "./support/scripted-model.js";
import {
  EvalBillingError,
  payEvalIteration,
} from "../src/eval-iteration-payment.js";
import {
  STAGE_ANALYZER_VERSION,
  type StageResultRow,
} from "../src/contract/index.js";
import { createSuiteFileRunner } from "../src/suite-file-run/run-suite-file.js";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import type {
  SuiteFileCaseEngine,
  SuiteFileCaseEngineInput,
  SuiteFileCaseEngineIteration,
} from "../src/suite-file-run/case-engine.js";
import type { RunSuiteFileOptions } from "../src/suite-file-run/types.js";
import type { EvalRunEvent } from "../src/eval-run-event-types.js";
import {
  servePolicyTargetFixture,
  type PolicyTargetFixture,
} from "./support/policy-target-fixture.js";

let fixture: PolicyTargetFixture;

beforeEach(async () => {
  fixture = await servePolicyTargetFixture();
});

afterEach(async () => {
  await fixture.close();
  vi.mocked(payEvalIteration).mockReset();
  vi.mocked(payEvalIteration).mockResolvedValue("test-payment");
});

function suite({
  iterations = 2,
  extraDefaults = "",
}: { iterations?: number; extraDefaults?: string } = {}): string {
  return `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_case_engine
  name: case engine
target:
  servers:
    - name: notes
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: ${iterations}
  passThreshold: 1
  validity: {}
${extraDefaults}cases:
  - id: c_read
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 7
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: read_note
`;
}

function options(
  extra: Partial<RunSuiteFileOptions> = {}
): RunSuiteFileOptions {
  return {
    servers: {
      notes: { config: { url: fixture.url }, source: "test-binding" },
    },
    inference: { mode: "byok", providerKeys: { anthropic: "sk-ant-test-key" } },
    ...extra,
  };
}

const stageRows: StageResultRow[] = [
  { stage: "connection", state: "passed" },
  { stage: "discovery", state: "passed" },
  { stage: "selection", state: "passed" },
  { stage: "call", state: "passed" },
  { stage: "response", state: "passed" },
  { stage: "userValue", state: "passed" },
];

/** A passing iteration, with the row metadata the app writes. */
function passed(iterationNumber: number): SuiteFileCaseEngineIteration {
  return {
    iterationNumber,
    status: "completed",
    passed: true,
    toolCalls: [{ toolName: "read_note", arguments: { id: "7" } }],
    usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    metadata: {
      stageResults: stageRows,
      stageAnalyzerVersion: STAGE_ANALYZER_VERSION,
      stageMeasurements: { measured: true },
    },
    durationMs: 5,
  };
}

/**
 * Behaves as the app's engine does around the caller's hook: an iteration the
 * hook refuses, and every one after it, is skipped with the refusal.
 */
function engineDouble(inputs: SuiteFileCaseEngineInput[]): SuiteFileCaseEngine {
  return async (input) => {
    inputs.push(input);
    const iterations: SuiteFileCaseEngineIteration[] = [];
    let refusal: string | undefined;
    for (let n = 1; n <= input.testCase.iterations; n += 1) {
      if (refusal === undefined) {
        try {
          await input.beforeIteration?.(n);
          iterations.push(passed(n));
          continue;
        } catch (error) {
          refusal = error instanceof Error ? error.message : String(error);
        }
      }
      iterations.push({
        iterationNumber: n,
        status: "skipped",
        passed: false,
        error: refusal,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        durationMs: 0,
      });
    }
    return {
      iterations,
      limits: {
        maxStepsPerTurn: 20,
        iterationTimeoutMs: input.iterationTimeoutMs ?? 600_000,
        iterationConcurrency: Math.min(input.iterationConcurrency ?? 1, 8),
      },
    };
  };
}

describe("runSuiteFile on a case engine", () => {
  it("runs a case with no host on the app's default client, and reports it", async () => {
    const inputs: SuiteFileCaseEngineInput[] = [];
    const { run } = createSuiteFileRunner({ caseEngine: engineDouble(inputs) });

    const result = await run(suite(), options({ concurrency: 12 }));

    expect(result.verdict).toBe("passed");
    expect(inputs[0]?.hostConfig).toEqual({
      hostStyle: "claude",
      temperature: 0.7,
    });
    // The engine opens a case's own connections on a manager the SDK builds.
    expect(inputs[0]?.createClientManager?.()).toBeInstanceOf(MCPClientManager);
    const execution = result.report.metadata.execution;
    expect(execution.runner).toBe("mcpjam-app");
    expect(execution.settings).toMatchObject({
      temperature: 0.7,
      maxSteps: 20,
      iterationTimeoutMs: 600_000,
      // What the engine ran at once, not what was asked for.
      concurrency: 8,
    });
  });

  it("lets the file's own temperature win over the default client's", async () => {
    const inputs: SuiteFileCaseEngineInput[] = [];
    const { run } = createSuiteFileRunner({ caseEngine: engineDouble(inputs) });

    const result = await run(
      suite({ extraDefaults: "  temperature: 0.2\n" }),
      options()
    );

    expect(inputs[0]?.hostConfig).toEqual({
      hostStyle: "claude",
      temperature: 0.2,
    });
    expect(result.report.metadata.execution.settings.temperature).toBe(0.2);
  });

  it("hands the engine the caller's own iteration timeout, and says a step limit was ignored", async () => {
    const inputs: SuiteFileCaseEngineInput[] = [];
    const { run } = createSuiteFileRunner({ caseEngine: engineDouble(inputs) });

    const result = await run(
      suite(),
      options({ iterationTimeoutMs: 45_000, maxSteps: 4 })
    );

    expect(inputs[0]?.iterationTimeoutMs).toBe(45_000);
    expect(result.report.metadata.execution.settings.iterationTimeoutMs).toBe(
      45_000
    );
    expect(result.warnings.join(" ")).toContain("maxSteps was ignored");

    inputs.length = 0;
    await run(suite(), options());
    expect(inputs[0]?.iterationTimeoutMs).toBeUndefined();
  });

  it("reports the stage chain the app wrote at the top of the row's metadata", async () => {
    const { run } = createSuiteFileRunner({ caseEngine: engineDouble([]) });

    const result = await run(suite({ iterations: 1 }), options());

    expect(result.cases[0]?.iterations[0]?.stage).toEqual({
      stageResults: stageRows,
      stageAnalyzerVersion: STAGE_ANALYZER_VERSION,
      stageMeasurements: { measured: true },
    });
  });

  it("skips what billing refused, and keeps the refusal's own cause", async () => {
    vi.mocked(payEvalIteration)
      .mockResolvedValueOnce("paid-first")
      .mockRejectedValueOnce(
        new EvalBillingError(
          "Platform billing is unavailable.",
          "PLATFORM_BILLING_UNAVAILABLE"
        )
      );
    const { run } = createSuiteFileRunner({ caseEngine: engineDouble([]) });

    const result = await run(suite({ iterations: 3 }), options());

    expect(result.termination).toBe("stopped");
    expect(
      result.cases[0]?.iterations.map(({ status, error }) => ({
        status,
        error,
      }))
    ).toEqual([
      { status: "completed", error: undefined },
      { status: "skipped", error: "Platform billing is unavailable." },
      { status: "skipped", error: "Platform billing is unavailable." },
    ]);
    const billing = result.issues.find((issue) => issue.category === "billing");
    expect(billing?.message).toContain("Platform billing is unavailable.");
  });

  it("raises the issue a model refusal calls for, as the SDK's own path does", async () => {
    const events: EvalRunEvent[] = [];
    const { run } = createSuiteFileRunner({
      createLanguageModel: (model) =>
        scriptedModel(model, () => ({
          error: new APICallError({
            message: "invalid x-api-key",
            url: "https://api.anthropic.com/v1/messages",
            requestBodyValues: {},
            statusCode: 401,
            isRetryable: false,
          }),
        })) as never,
      // Calls the case's model once, as the app's engine would; the refusal's
      // stop cancels the iteration.
      caseEngine: async (input) => {
        await input.beforeIteration?.(1);
        const error = await generateText({
          model: input.createModel(),
          prompt: "Read note 7",
        }).then(
          () => "no refusal",
          (cause: unknown) => String(cause)
        );
        return {
          iterations: [
            {
              iterationNumber: 1,
              status: "cancelled",
              passed: false,
              error,
              toolCalls: [],
              usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
              durationMs: 1,
            },
          ],
        };
      },
    });

    const result = await run(
      suite({ iterations: 1 }),
      options({ onEvent: (event) => void events.push(event) })
    );

    expect(result.termination).toBe("stopped");
    expect(result.cases[0]?.iterations[0]).toMatchObject({
      status: "failed",
      refusal: "credentials",
    });
    // The event keeps the engine's status, as the SDK's own path sends it.
    expect(
      events.find((event) => event.type === "iterationFinish")
    ).toMatchObject({
      status: "cancelled",
      passed: false,
    });
    expect(
      result.issues
        .filter((issue) => issue.category === "credentials")
        .map((issue) => issue.code)
    ).toEqual(["CREDENTIALS_REJECTED"]);
  });

  it("labels a rate limit on the iteration it hit, and not on one a retry recovered", async () => {
    const rateLimited = () =>
      new APICallError({
        message: "Too Many Requests",
        url: "https://api.anthropic.com/v1/messages",
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: false,
      });
    let built = 0;
    const { run } = createSuiteFileRunner({
      // Iteration 1's model is limited once, then answers; iteration 2's never does.
      createLanguageModel: (model) => {
        built += 1;
        const recovers = built === 1;
        return scriptedModel(model, (context) =>
          recovers && context.callIndex > 0
            ? { text: "done" }
            : { error: rateLimited() }
        ) as never;
      },
      // Each iteration builds its own model and tries its call twice, as the
      // app's retries do. They overlap: iteration 2 runs out of attempts
      // before iteration 1's retry recovers, so that recovery mustn't clear
      // iteration 2's label.
      caseEngine: async (input) => {
        const models = new Map<number, ReturnType<typeof input.createModel>>();
        for (const iterationNumber of [1, 2]) {
          await input.beforeIteration?.(iterationNumber);
          models.set(iterationNumber, input.createModel(iterationNumber));
        }
        const errors = new Map<number, string | undefined>();
        for (const iterationNumber of [1, 2, 2, 1]) {
          if (
            errors.has(iterationNumber) &&
            errors.get(iterationNumber) === undefined
          )
            continue;
          errors.set(
            iterationNumber,
            await generateText({
              model: models.get(iterationNumber)!,
              prompt: "Read note 7",
              maxRetries: 0,
            }).then(
              () => undefined,
              (cause: unknown) => String(cause)
            )
          );
        }
        const iterations: SuiteFileCaseEngineIteration[] = [1, 2].map(
          (iterationNumber) => ({
            iterationNumber,
            status: "failed",
            passed: false,
            error: errors.get(iterationNumber) ?? "read_note was never called",
            toolCalls: [],
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            durationMs: 1,
          })
        );
        return { iterations };
      },
    });

    const result = await run(suite({ iterations: 2 }), options());

    expect(
      result.cases[0]?.iterations.map((iteration) => iteration.refusal)
    ).toEqual([undefined, "rateLimited"]);
    // A rate limit stops nothing and raises no run issue.
    expect(result.termination).not.toBe("stopped");
  });

  it("reports each iteration's run events, as the SDK's own path does", async () => {
    const events: EvalRunEvent[] = [];
    const score = {
      scorerId: "predicate:read",
      scorerVersion: "1",
      definitionHash: "sha256:def",
      status: "scored",
      value: 1,
      passThreshold: 1,
      passed: true,
      deterministic: true,
    };
    const { run } = createSuiteFileRunner({
      caseEngine: async (input) => {
        const iterations: SuiteFileCaseEngineIteration[] = [];
        for (let n = 1; n <= input.testCase.iterations; n += 1) {
          await input.beforeIteration?.(n);
          iterations.push({ ...passed(n), metadata: { scores: [score] } });
        }
        return { iterations };
      },
    });

    await run(
      suite({ iterations: 2 }),
      options({ onEvent: (event) => void events.push(event) })
    );

    const perIteration = events.flatMap((event) =>
      event.type === "iterationStart" || event.type === "iterationFinish"
        ? [`${event.type}:${event.iterationNumber}`]
        : []
    );
    expect(perIteration).toEqual([
      "iterationStart:1",
      "iterationStart:2",
      "iterationFinish:1",
      "iterationFinish:2",
    ]);
    expect(
      events.find((event) => event.type === "iterationFinish")
    ).toMatchObject({
      status: "completed",
      passed: true,
      evaluatorResults: [
        expect.objectContaining({ evaluatorId: "predicate:read" }),
      ],
    });
    expect(events.find((event) => event.type === "runFinish")).toMatchObject({
      iterations: { finished: 2, passed: 2 },
    });
  });

  it("names the app's engine even when the engine failed", async () => {
    const { run } = createSuiteFileRunner({
      caseEngine: async () => {
        throw new Error("engine exploded");
      },
    });

    const result = await run(suite({ iterations: 1 }), options());

    expect(result.report.metadata.execution.runner).toBe("mcpjam-app");
    expect(result.issues.map((issue) => issue.message).join(" ")).toContain(
      "engine exploded"
    );
  });

  it("uploads engine-path trace.widgetSnapshots preserving widget JS while redacting env secrets", async () => {
    const envSecret = "engine_widget_env_secret_919191";
    const widgetHtml = [
      "<!doctype html><html><body><script>",
      'function onKeyDown(e){if(e.code==="Enter"){submit()}}',
      'const hdrs = { cookie: "theme=dark", ok: true };',
      `const leaked = "${envSecret}";`,
      "</script></body></html>",
    ].join("\n");

    const uploadReporter = vi.fn(async () => ({
      suiteId: "suite_db_widget",
      runId: "run_db_widget",
      projectId: "proj_123",
      url: "https://app.mcpjam.com/evals/suite_db_widget/runs/run_db_widget?project=proj_123",
      status: "completed" as const,
      result: "passed" as const,
      summary: { total: 1, passed: 1, failed: 0, passRate: 100 },
    }));

    const { run } = createSuiteFileRunner({
      createClientManager: () => {
        const manager = new MCPClientManager();
        const origConnect = manager.connectToServer.bind(manager);
        vi.spyOn(manager, "connectToServer").mockImplementation(
          (name, _config, opts) => origConnect(name, { url: fixture.url }, opts)
        );
        return manager;
      },
      caseEngine: async () => ({
        iterations: [
          {
            ...passed(1),
            trace: {
              messages: [
                { role: "user", content: "Read note 7" },
                { role: "assistant", content: "Rendered note card" },
              ],
              widgetSnapshots: [
                {
                  toolCallId: "call_widget_1",
                  toolName: "read_note",
                  protocol: "mcp-apps",
                  serverId: "notes",
                  resourceUri: "ui://note-card",
                  toolMetadata: { note: `token=${envSecret}` },
                  widgetHtml,
                },
              ],
            },
          },
        ],
        limits: {
          maxStepsPerTurn: 20,
          iterationTimeoutMs: 600_000,
          iterationConcurrency: 1,
        },
      }),
    });

    const result = await run(
      suite({ iterations: 1 }),
      options({
        servers: {
          notes: {
            config: {
              command: "node",
              args: ["notes-server.js"],
              env: { API_SECRET: envSecret },
            },
            source: "test-binding",
          },
        },
        mcpjam: {
          project: "proj_123",
          baseUrl: "https://app.mcpjam.com",
          getAuth: async () => "tok_test",
        },
        upload: true,
        uploadReporter,
      })
    );

    expect(result.upload?.status).toBe("uploaded");
    expect(uploadReporter).toHaveBeenCalledTimes(1);
    const uploadedTrace = uploadReporter.mock.calls[0]?.[0]?.results?.[0]
      ?.trace as
      | {
          widgetSnapshots?: Array<{
            widgetHtml?: string;
            toolMetadata?: Record<string, unknown>;
          }>;
        }
      | undefined;
    const outHtml = uploadedTrace?.widgetSnapshots?.[0]?.widgetHtml ?? "";
    expect(outHtml).toContain('if(e.code==="Enter"){submit()}');
    expect(outHtml).toContain(
      'const hdrs = { cookie: "theme=dark", ok: true };'
    );
    expect(outHtml).not.toContain(envSecret);
    expect(outHtml).toContain('const leaked = "[REDACTED]";');
    expect(
      JSON.stringify(uploadedTrace?.widgetSnapshots?.[0]?.toolMetadata)
    ).not.toContain(envSecret);
  });
});
