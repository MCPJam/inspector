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

function suiteCase(steps: string): ResolvedEvalSuiteFileCase {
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
  iterations: 2
  passThreshold: 1
  validity: {}
cases:
  - id: c1
    title: reads the note
    steps:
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

  it("records an iteration the caller refused before it ran, and runs no model for it", async () => {
    const testCase = suiteCase(`      - id: s1
        kind: prompt
        prompt: Read note 1
`);
    const createModel = vi.fn(() => notesModel());
    const result = await runSuiteFileCaseLocally({
      testCase,
      model: { id: "claude-haiku-4.5", provider: "anthropic" },
      createModel,
      manager,
      serverIds: ["notes"],
      beforeIteration: async (iterationNumber) => {
        if (iterationNumber === 2) throw new Error("out of credits");
      },
    });

    expect(result.iterations[0]).toMatchObject({ status: "completed" });
    expect(result.iterations[1]?.status).not.toBe("completed");
    expect(result.iterations[1]?.passed).toBe(false);
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(backendAttempts).toEqual([]);
  });
});
