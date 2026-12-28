/**
 * The calls `onProgress` and `onFailure` receive today, recorded so a change
 * to how runners deliver them can be checked against the same sequence: the
 * arguments, their order, and where a failing observer is reported.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as receipts from "../src/eval-reporting-receipt.js";
import { EvalSuite } from "../src/EvalSuite.js";
import { EvalTest } from "../src/EvalTest.js";
import type { HostExecutor } from "../src/HostExecutor.js";
import { PromptResult } from "../src/PromptResult.js";
import { PlatformApiClient } from "../src/platform/client.js";
import type { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import { createSuiteFileRunner } from "../src/suite-file-run/run-suite-file.js";
import type {
  RunSuiteFileOptions,
  SuiteFileRunProgressEvent,
} from "../src/suite-file-run/types.js";
import {
  servePolicyTargetFixture,
  type PolicyTargetFixture,
} from "./support/policy-target-fixture.js";
import { callThenAnswer, scriptedModel } from "./support/scripted-model.js";

function promptResult(prompt: string): PromptResult {
  return PromptResult.from({
    prompt,
    messages: [
      { role: "user", content: prompt },
      { role: "assistant", content: "done" },
    ],
    text: "done",
    toolCalls: [],
    usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
    latency: { e2eMs: 10, llmMs: 8, mcpMs: 2 },
  });
}

function executor(): HostExecutor {
  const create = (): HostExecutor => {
    let history: PromptResult[] = [];
    return {
      run: async (message: string) => {
        const result = promptResult(message);
        history.push(result);
        return result;
      },
      withOptions: () => create(),
      getPromptHistory: () => [...history],
      resetPromptHistory: () => {
        history = [];
      },
    };
  };
  return create();
}

/** Fails the iterations whose 1-based number is listed. */
function evalCase(id: string, failing: number[] = []) {
  let iteration = 0;
  return new EvalTest({
    id,
    name: id,
    test: async (agent) => {
      iteration += 1;
      const number = iteration;
      await agent.run(`${id} ${number}`);
      return !failing.includes(number);
    },
  });
}

describe("EvalTest observer calls", () => {
  it("reports each iteration, then the failure report once, in order", async () => {
    const calls: string[] = [];
    const result = await evalCase("c_progress", [2]).run(executor(), {
      iterations: 3,
      concurrency: 1,
      mcpjam: { enabled: false },
      onProgress: (completed, total) =>
        calls.push(`progress ${completed}/${total}`),
      onFailure: (report) => calls.push(`failure ${report.split("\n")[0]}`),
    });
    expect(calls).toEqual([
      "progress 1/3",
      "progress 2/3",
      "progress 3/3",
      "failure === Failed Iteration 1/1 ===",
    ]);
    expect(result.observerErrors).toEqual([]);
  });

  it("counts completed iterations in order when they run at once", async () => {
    const calls: Array<[number, number]> = [];
    await evalCase("c_parallel").run(executor(), {
      iterations: 3,
      concurrency: 3,
      mcpjam: { enabled: false },
      onProgress: (completed, total) => calls.push([completed, total]),
    });
    expect(calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it("reports progress for iterations a run cancelled before it started", async () => {
    const calls: Array<[number, number]> = [];
    const result = await evalCase("c_cancelled").run(executor(), {
      iterations: 3,
      signal: AbortSignal.abort(new Error("cancelled")),
      onProgress: (completed, total) => calls.push([completed, total]),
    });
    expect(result.iterationDetails.map((row) => row.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it("calls onFailure before the upload and the summary table", async () => {
    const calls: string[] = [];
    vi.spyOn(receipts, "captureEvalReporting").mockImplementation(
      async (input) => {
        calls.push("upload");
        return {
          receipt: {
            schemaVersion: 1,
            state: "persisted",
            acceptedIterations: input.results.length,
            acknowledgedIterations: input.results.length,
            pendingIterations: 0,
          },
        };
      }
    );
    vi.spyOn(console, "log").mockImplementation(() => {
      calls.push("summary");
    });
    await evalCase("c_order", [1]).run(executor(), {
      iterations: 1,
      summary: "table",
      mcpjam: { apiKey: "sk_test" },
      onFailure: () => calls.push("failure"),
    });
    expect(calls).toEqual(["failure", "upload", "summary"]);
    vi.restoreAllMocks();
  });

  it("sets no observer errors when no observer was given", async () => {
    const result = await evalCase("c_none").run(executor(), {
      iterations: 1,
      mcpjam: { enabled: false },
    });
    expect(result.observerErrors).toBeUndefined();
  });

  it("records one error per throwing call without changing the result", async () => {
    const result = await evalCase("c_throw", [1]).run(executor(), {
      iterations: 2,
      concurrency: 1,
      mcpjam: { enabled: false },
      onProgress: () => {
        throw new Error("progress observer");
      },
      onFailure: () => {
        throw new Error("failure observer");
      },
    });
    expect(result.failures).toBe(1);
    expect(result.observerErrors).toEqual([
      { callback: "onProgress", message: "onProgress callback failed" },
      { callback: "onProgress", message: "onProgress callback failed" },
      { callback: "onFailure", message: "onFailure callback failed" },
    ]);
  });

  it("records rejecting observers before the run resolves", async () => {
    const result = await evalCase("c_reject", [1]).run(executor(), {
      iterations: 2,
      concurrency: 1,
      mcpjam: { enabled: false },
      onProgress: async () => {
        throw new Error("progress observer");
      },
      onFailure: async () => {
        throw new Error("failure observer");
      },
    });
    expect(result.observerErrors).toEqual([
      { callback: "onProgress", message: "onProgress callback failed" },
      { callback: "onProgress", message: "onProgress callback failed" },
      { callback: "onFailure", message: "onFailure callback failed" },
    ]);
  });
});

describe("EvalSuite observer calls", () => {
  it("adds each case's iterations to an overall count", async () => {
    const calls: Array<[number, number]> = [];
    const failures: string[] = [];
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(evalCase("c_first", [1]));
    suite.add(evalCase("c_second"));
    const result = await suite.run(executor(), {
      iterations: 2,
      concurrency: 1,
      onProgress: (completed, total) => calls.push([completed, total]),
      onFailure: (report) => failures.push(report.split("\n")[0]!),
    });
    expect(calls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    expect(failures).toEqual(["=== Failed Iteration 1/1 ==="]);
    expect(result.tests.get("c_first")?.observerErrors).toEqual([]);
    expect(result.tests.get("c_second")?.observerErrors).toEqual([]);
  });

  it("records a throwing suite observer on the case that called it", async () => {
    const suite = new EvalSuite({ mcpjam: { enabled: false } });
    suite.add(evalCase("c_first"));
    suite.add(evalCase("c_second"));
    let calls = 0;
    const result = await suite.run(executor(), {
      iterations: 2,
      concurrency: 1,
      onProgress: (completed) => {
        calls += 1;
        if (completed === 3) throw new Error("observer");
      },
    });
    expect(calls).toBe(4);
    expect(result.aggregate.successes).toBe(4);
    expect(result.tests.get("c_first")?.observerErrors).toEqual([]);
    expect(result.tests.get("c_second")?.observerErrors).toEqual([
      { callback: "onProgress", message: "onProgress callback failed" },
    ]);
  });

  describe("with several saved clients", () => {
    const detail = (name: string) => ({
      id: name.toLowerCase(),
      name,
      configId: `${name}-config`,
      versionId: `${name}-v1`,
      versionNumber: 1,
      ownerScope: null,
      config: {
        hostStyle: "claude",
        modelId: "anthropic/claude-haiku-4.5",
        systemPrompt: "prompt",
        temperature: 0,
        requireToolApproval: false,
        respectToolVisibility: true,
        serverIds: [],
        clientCapabilities: {},
        hostContext: {},
        connectionDefaults: {},
      },
    });
    const manager = () =>
      ({
        listServers: () => [],
        getConnectionStatus: vi.fn(() => "connected"),
        getToolsForAiSdk: vi.fn(async () => ({})),
        getServerReplayConfigs: () => [],
      }) as unknown as MCPClientManager;
    afterEach(() => vi.restoreAllMocks());

    it("adds every client's iterations to one overall count", async () => {
      vi.spyOn(PlatformApiClient.prototype, "getClient").mockImplementation(
        async ({ client }) => detail(client)
      );
      const suite = new EvalSuite({ mcpjam: { enabled: false } });
      suite.add(
        new EvalTest({ id: "c_client", name: "case", test: async () => true })
      );
      const calls: Array<[number, number]> = [];
      await suite.runWithClient(
        {
          client: ["Claude", "Astra"],
          projectId: "project1",
          apiKey: "sk_test",
          manager: manager(),
        },
        {
          iterations: 2,
          concurrency: 1,
          onProgress: (completed, total) => calls.push([completed, total]),
        }
      );
      expect(calls).toEqual([
        [1, 4],
        [2, 4],
        [3, 4],
        [4, 4],
      ]);
    });
  });
});

describe("runSuiteFile progress events", () => {
  let fixture: PolicyTargetFixture;
  beforeEach(async () => {
    fixture = await servePolicyTargetFixture();
  });
  afterEach(async () => {
    await fixture.close();
  });

  const caseYaml = (id: string) => `  - id: ${id}
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 7
      - id: a1
        kind: assert
        assertion:
          type: toolCalledWith
          toolName: read_note
          args:
            args: {}
`;
  const suiteYaml = (cases: string) => `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_observer_calls
  name: observer calls
target:
  servers:
    - name: notes
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 2
  passThreshold: 1
  validity: {}
cases:
${cases}`;
  const run = (options: Partial<RunSuiteFileOptions>, cases: string) =>
    createSuiteFileRunner({
      createLanguageModel: (model) =>
        scriptedModel(
          model,
          callThenAnswer(() => ({ toolName: "read_note", input: { id: "7" } }))
        ) as never,
    }).run(suiteYaml(cases), {
      servers: { notes: { config: { url: fixture.url }, source: "test" } },
      inference: { mode: "byok", providerKeys: { anthropic: "sk-ant-test" } },
      ...options,
    });

  it("sends setup, identity, case and iteration events in order", async () => {
    const events: string[] = [];
    const result = await run(
      {
        onProgress: (event: SuiteFileRunProgressEvent) =>
          events.push(JSON.stringify(event)),
      },
      caseYaml("c_one") + caseYaml("c_two")
    );
    expect(result.verdict).toBe("passed");
    expect(events).toEqual([
      '{"type":"setup","stage":"credentials"}',
      '{"type":"identity","organizationId":"test-org","projectId":"test-project"}',
      '{"type":"setup","stage":"connect","server":"notes"}',
      '{"type":"setup","stage":"discover"}',
      '{"type":"caseStart","caseId":"c_one","index":0,"total":2,"iterations":2}',
      '{"type":"iteration","caseId":"c_one","completed":1,"total":2}',
      '{"type":"iteration","caseId":"c_one","completed":2,"total":2}',
      '{"type":"caseFinish","caseId":"c_one","state":"completed"}',
      '{"type":"caseStart","caseId":"c_two","index":1,"total":2,"iterations":2}',
      '{"type":"iteration","caseId":"c_two","completed":1,"total":2}',
      '{"type":"iteration","caseId":"c_two","completed":2,"total":2}',
      '{"type":"caseFinish","caseId":"c_two","state":"completed"}',
    ]);
  });

  it("finishes a case it never started", async () => {
    const controller = new AbortController();
    const events: SuiteFileRunProgressEvent[] = [];
    const result = await run(
      {
        signal: controller.signal,
        onProgress: (event) => {
          events.push(event);
          if (event.type === "caseFinish") controller.abort(new Error("stop"));
        },
      },
      caseYaml("c_one") + caseYaml("c_two")
    );
    expect(result.termination).toBe("aborted");
    expect(events.filter((event) => event.type.startsWith("case"))).toEqual([
      { type: "caseStart", caseId: "c_one", index: 0, total: 2, iterations: 2 },
      { type: "caseFinish", caseId: "c_one", state: "completed" },
      { type: "caseFinish", caseId: "c_two", state: "notStarted" },
    ]);
  });

  it("warns once for a failing observer, never as an issue", async () => {
    const result = await run(
      {
        onProgress: () => {
          throw new Error("observer");
        },
      },
      caseYaml("c_one")
    );
    expect(result.verdict).toBe("passed");
    expect(
      result.warnings.filter((warning) => warning.includes("onProgress"))
    ).toEqual(["An onProgress observer failed; its failure was ignored."]);
    expect(
      result.issues.filter((issue) => issue.category === "observer")
    ).toEqual([]);
  });
});
