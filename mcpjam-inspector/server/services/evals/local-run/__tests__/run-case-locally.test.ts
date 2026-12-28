import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import {
  MCPClientManager,
  loadEvalSuiteFile,
  type ResolvedEvalSuiteFileCase,
} from "@mcpjam/sdk";

// Every Convex call the runner attempts is recorded, so a test can show the
// run never reached a backend.
const backendAttempts = vi.hoisted(() => [] as string[]);
vi.mock("../no-backend", async (original) => {
  const actual = await original<typeof import("../no-backend")>();
  return {
    ...actual,
    noBackendConvexClient: () => {
      const client = actual.noBackendConvexClient();
      for (const method of ["query", "mutation", "action"] as const) {
        const refuse = client[method].bind(client);
        client[method] = ((...args: Parameters<typeof refuse>) => {
          backendAttempts.push(method);
          return refuse(...args);
        }) as typeof client[typeof method];
      }
      return client;
    },
  };
});

import { runAsHeadlessLocalHarness } from "../../../../utils/harness/local/headless.js";
import { prepareLocalHarnessRun } from "../../../../utils/harness/local/run-resources.js";
vi.mock("../../../../utils/harness/local/run-resources.js", { spy: true });

import { runSuiteFileCaseLocally } from "../run-case-locally";

const NOTES_SERVER = fileURLToPath(
  new URL("./fixtures/notes-server.mjs", import.meta.url),
);

const USAGE = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};
const finish = (unified: string) => ({
  type: "finish",
  finishReason: { unified, raw: unified },
  usage: USAGE,
});
const say = (text: string) => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: text },
  { type: "text-end", id: "t1" },
  finish("stop"),
];
let callCounter = 0;
const call = (toolName: string, input: Record<string, unknown>) => [
  { type: "stream-start", warnings: [] },
  {
    type: "tool-call",
    toolCallId: `call-${++callCounter}`,
    toolName,
    input: JSON.stringify(input),
  },
  finish("tool-calls"),
];

type PromptMessage = { role: string; content: unknown };

/** Reads note 1 when the latest user message asks to read; otherwise talks. */
function notesModel() {
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const messages = prompt as unknown as PromptMessage[];
      const lastUser = messages.map((m) => m.role).lastIndexOf("user");
      const afterTool = messages.slice(lastUser + 1).some((m) => m.role === "tool");
      const userText = JSON.stringify(messages[lastUser]?.content ?? "");
      const chunks = afterTool
        ? say("Done.")
        : /read/i.test(userText)
          ? call("read_note", { id: "1" })
          : say("Nothing to read.");
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

/** Buys milk when asked, and keeps what the tool answered. */
function buyModel(toolResults: string[]) {
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const messages = prompt as unknown as PromptMessage[];
      const lastUser = messages.map((m) => m.role).lastIndexOf("user");
      const tool = messages.slice(lastUser + 1).find((m) => m.role === "tool");
      if (tool) toolResults.push(JSON.stringify(tool.content));
      const chunks = tool ? say("Done.") : call("buy_milk", {});
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

/** Starts a model call that never finishes until it is aborted. */
function hangingModel(onCall: () => void) {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      onCall();
      return {
        stream: new ReadableStream({
          start(stream) {
            abortSignal?.addEventListener(
              "abort",
              () => stream.error(abortSignal.reason ?? new Error("aborted")),
              { once: true },
            );
          },
        }),
      };
    },
  });
}

function suiteCase(
  steps: string,
  { iterations = 2, extra = "" }: { iterations?: number; extra?: string } = {},
): ResolvedEvalSuiteFileCase {
  const loaded = loadEvalSuiteFile(`schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_local_engine
  name: local engine test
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
cases:
  - id: c1
    title: reads the note
${extra}    steps:
${steps}`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.findings));
  return loaded.resolved.enabledCases[0]!;
}

describe("runSuiteFileCaseLocally", () => {
  let manager: MCPClientManager;

  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    backendAttempts.length = 0;
    // The model is a double and the server speaks stdio: any fetch at all
    // would be the run reaching a backend.
    fetchSpy = vi.spyOn(globalThis, "fetch");
    manager = new MCPClientManager({}, { lazyConnect: true });
    await manager.connectToServer("notes", {
      command: process.execPath,
      args: [NOTES_SERVER],
    });
  });

  afterEach(async () => {
    await manager.disconnectAllServers();
    fetchSpy.mockRestore();
  });

  it("runs every iteration on the app's runner and sends nothing to a backend", async () => {
    const testCase = suiteCase(`      - id: s1
        kind: prompt
        prompt: Read note 1
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: read_note
`);
    const result = await runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel: () => notesModel(),
      manager,
      serverIds: ["notes"],
    });

    expect(result.iterations.map((iteration) => iteration.iterationNumber)).toEqual([1, 2]);
    for (const iteration of result.iterations) {
      expect(iteration).toMatchObject({ status: "completed", passed: true });
      expect(iteration.error).toBeUndefined();
      expect(iteration.toolCalls.map((toolCall) => toolCall.toolName)).toEqual(["read_note"]);
      // Graded on the v2 policy, as a hosted file-owned suite is.
      expect(iteration.metadata).toMatchObject({
        scores: expect.any(Array),
        evaluationConfig: expect.objectContaining({ hash: expect.any(String) }),
      });
    }
    // The app's limits: its per-turn step limit and its iteration budget.
    expect(result.limits).toEqual({
      maxStepsPerTurn: 20,
      iterationTimeoutMs: 600_000,
      iterationConcurrency: 1,
    });
    expect(backendAttempts).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("grades an assertion at its step, as the app does", async () => {
    // The read happens on the SECOND prompt; the assertion sits after the
    // first. The SDK's own runner graded it against the whole transcript and
    // passed; the app grades it where it stands and fails it.
    const testCase = suiteCase(`      - id: s1
        kind: prompt
        prompt: Say hello
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: read_note
      - id: s2
        kind: prompt
        prompt: Read note 1
`);
    const result = await runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel: () => notesModel(),
      manager,
      serverIds: ["notes"],
    });

    for (const iteration of result.iterations) {
      expect(iteration.status).toBe("completed");
      expect(iteration.passed).toBe(false);
    }
    expect(backendAttempts).toEqual([]);
  });

  it("settles every unstarted row when headless preparation fails", async () => {
    const testCase = suiteCase(
      `      - id: s1
        kind: prompt
        prompt: Read note 1
`,
      { iterations: 2 },
    );
    vi.mocked(prepareLocalHarnessRun).mockRejectedValue(new Error("Consent revoked"));
    try {
      const result = await runSuiteFileCaseLocally({
        testCase,
        model: { id: "claude-haiku-4.5", provider: "anthropic" },
        createModel: () => notesModel(),
        manager,
        serverIds: ["notes"],
        hostConfig: { harness: "claude-code" },
        localHarness: { projectId: "project", subject: "member", modelFetch: vi.fn() },
      });
      expect(result.iterations).toHaveLength(2);
      for (const row of result.iterations) {
        expect(row).toMatchObject({ status: "setup_failed", error: "Consent revoked" });
      }
    } finally {
      vi.mocked(prepareLocalHarnessRun).mockRestore();
    }
  });

  it.each([false, true])("skips an iteration the caller refused before it ran, and every later one, with the refusal (headless %s)", async (headless) => {
    const testCase = suiteCase(
      `      - id: s1
        kind: prompt
        prompt: Read note 1
`,
      { iterations: 3 },
    );
    const createModel = vi.fn(() => notesModel());
    const run = () => runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel,
      manager,
      serverIds: ["notes"],
      beforeIteration: async (iterationNumber) => {
        if (iterationNumber === 2) throw new Error("Platform billing is unavailable.");
      },
    });

    // Exercise headless case settlement with the same deterministic model.
    const result = headless
      ? await runAsHeadlessLocalHarness(
          { projectId: "project", subject: "member", modelFetch: vi.fn() },
          run,
        )
      : await run();

    expect(result.iterations.map(({ status, passed, error }) => ({ status, passed, error }))).toEqual([
      { status: "completed", passed: true, error: undefined },
      { status: "skipped", passed: false, error: "Platform billing is unavailable." },
      { status: "skipped", passed: false, error: "Platform billing is unavailable." },
    ]);
    // Built once, for the one iteration that ran, and told which one it is.
    expect(createModel.mock.calls).toEqual([[1]]);
    expect(backendAttempts).toEqual([]);
  });

  it("answers a server's question with the case's saved reply", async () => {
    const testCase = suiteCase(
      `      - id: s1
        kind: prompt
        prompt: Buy milk
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: buy_milk
`,
      {
        iterations: 1,
        extra: `    inputAnswers:
      - tool: buy_milk
        action: accept
        content:
          confirm: true
`,
      },
    );
    const toolResults: string[] = [];
    const result = await runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel: () => buyModel(toolResults),
      manager,
      createClientManager: () => new MCPClientManager({}, { lazyConnect: true }),
      serverIds: ["notes"],
    });

    expect(result.iterations).toHaveLength(1);
    expect(result.iterations[0]).toMatchObject({ status: "completed", passed: true });
    // The tool saw the reply: what it answered reached the model.
    const answered = toolResults.join("\n").replace(/\\/g, "");
    expect(answered).toContain('"action":"accept"');
    expect(answered).toContain('"confirm":true');
    // The reply connection is the case's own; the caller's stays as it was.
    expect(manager.listServers()).toEqual(["notes"]);
    expect(backendAttempts).toEqual([]);
  });

  it("stops at once when the caller cancels", async () => {
    const testCase = suiteCase(`      - id: s1
        kind: prompt
        prompt: Read note 1
`);
    const controller = new AbortController();
    let markCalled!: () => void;
    const called = new Promise<void>((resolve) => (markCalled = resolve));
    const running = runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel: () => hangingModel(markCalled),
      manager,
      serverIds: ["notes"],
      signal: controller.signal,
    });
    await called;
    const abortedAt = Date.now();
    controller.abort();
    const result = await running;

    // Not at the next status poll (10 s), nor after the stop's grace (30 s).
    expect(Date.now() - abortedAt).toBeLessThan(5_000);
    expect(result.iterations.map((iteration) => iteration.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(backendAttempts).toEqual([]);
  });
});
