import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { MCPClientManager } from "@mcpjam/sdk";
import { runEvalSuiteWithAiSdk } from "../../../evals-runner";
import { createLocalRun } from "../local-run";
import { NO_BACKEND_BEARER, noBackendConvexClient } from "../no-backend";

const NOTES_SERVER = fileURLToPath(
  new URL("./fixtures/notes-server.mjs", import.meta.url),
);

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function answeringModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Hello." },
          { type: "text-end", id: "t1" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE },
        ] as never[],
      }),
    }),
  });
}

describe("a caller-built model (createModel)", () => {
  let manager: MCPClientManager;

  beforeEach(async () => {
    manager = new MCPClientManager({}, { lazyConnect: true });
    await manager.connectToServer("notes", {
      command: process.execPath,
      args: [NOTES_SERVER],
    });
  });

  afterEach(async () => {
    await manager.disconnectAllServers();
  });

  it("runs the case even when its saved org selection and the org's key policy would route it elsewhere", async () => {
    const local = createLocalRun({
      runId: "local-run-test",
      suiteId: "local-suite-test",
      cases: [
        {
          testCaseId: "c1",
          iterations: 1,
          snapshot: { title: "says hello", query: "Say hello", model: "claude-haiku-4.5", provider: "anthropic" },
        },
      ],
    });
    const createModel = vi.fn(() => answeringModel());

    await runEvalSuiteWithAiSdk({
      suiteId: "local-suite-test",
      runId: "local-run-test",
      gradingMode: "enforce",
      config: {
        tests: [
          {
            title: "says hello",
            query: "Say hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            testCaseId: "c1",
            steps: [{ id: "s1", kind: "prompt", prompt: "Say hello" }],
            // Without `createModel`, an org selection with no resolvable org
            // runtime is refused `credential_missing` before anything runs.
            selection: {
              modelId: "claude-haiku-4.5",
              source: "org",
              connectionRef: { kind: "orgProvider", id: "orgprov_acme" },
              fallback: { provider: "none", model: "none" },
            },
          },
        ],
        environment: { servers: ["notes"] },
      },
      orgModelConfig: { aiKeyPolicy: { requireOrgKeys: true }, providers: [] },
      convexClient: noBackendConvexClient(),
      runBackend: local.runBackend,
      convexHttpUrl: "",
      convexAuthToken: NO_BACKEND_BEARER,
      mcpClientManager: manager,
      recorder: local.recorder,
      createModel,
      harnessRuntimeVenue: "hosted",
    });

    const [row] = local.iterations();
    expect(row?.finish?.status).toBe("completed");
    expect(row?.finish?.error).toBeUndefined();
    expect(createModel).toHaveBeenCalledTimes(1);
    expect(createModel).toHaveBeenCalledWith(expect.anything(), {
      iterationNumber: 1,
    });
  });
});
