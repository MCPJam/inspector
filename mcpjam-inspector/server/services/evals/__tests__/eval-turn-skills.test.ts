/**
 * An eval run's frozen skills, from the runner to the engine and the turn
 * record.
 *
 * A harness run with a skill is here on purpose: a change at this seam once
 * handed a harness iteration its run's pins as agent tools as well, and every
 * harness run that had a skill failed before its first model call while runs
 * without skills stayed green. Only the engine and the local run's preparation
 * are mocked; the runner, `prepareChatV2` and the trace persist are real.
 */
import { runningEvalRow, mockEvalCheckpoints, mockLocalEvalInstallation } from "../../../test/support/native-eval-turn.js";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelSelection } from "@mcpjam/sdk";
import * as orgConfig from "../../../utils/org-model-config";

const localVenue = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock(
  "../../../utils/harness/local/run-resources",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../utils/harness/local/run-resources")
    >()),
    prepareLocalHarnessRun: localVenue.prepare,
  }),
);

vi.mock("../../../utils/mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

const assistantTurn = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (...args: unknown[]) => assistantTurn(...args),
}));

import type { SuiteRunRecorder } from "../recorder";
import { BODY, SKILL_URI, makeServerSkillWire } from "../../../test/support/server-skill-wire";
import type { TurnSkills } from "../../environments/turn-skills";
import { runEvalSuiteWithAiSdk } from "../../evals-runner";
import {
  preparedRunSkills,
  SERVER_SKILL_FILE,
  serverPinWithFile,
} from "../../../test/support/skill-delivery";

const MODEL = "anthropic/claude-sonnet-4.5";
const ORG_ANTHROPIC: ModelSelection = {
  modelId: MODEL,
  source: "org",
  connectionRef: { kind: "orgProvider", id: "orgprov_anthropic_1" },
  nativeModelId: "claude-sonnet-4-5",
  fallback: { provider: "none", model: "none" },
};

function manager() {
  return {
    getToolsForAiSdk: vi.fn(async () => ({})),
    listTools: vi.fn(async () => ({ tools: [] })),
    getAllToolAnnotations: vi.fn(() => ({})),
    hasCachedToolAnnotations: vi.fn(() => true),
    getConnectionStatus: vi.fn(() => "connected"),
    listServers: vi.fn(() => ["srv-1"]),
    getAllToolsMetadata: vi.fn(() => ({})),
    hasServer: vi.fn(() => true),
    getInitializationInfo: vi.fn(() => undefined),
    setPerRequestLogLevel: vi.fn(),
    onLogMessage: vi.fn(),
    getSkillsSupport: vi.fn(() => ({ active: false })),
    executeTool: vi.fn(),
  };
}

/** A Convex client that keeps the `turn` of each per-turn trace write. */
function recordingClient() {
  const turns: Record<string, unknown>[] = [];
  const client = {
    query: vi.fn(runningEvalRow),
    mutation: vi.fn(async () => ({ iterationId: "iter-1" })),
    action: vi.fn(
      async (name: string, args?: { turn?: Record<string, unknown> }) => {
        if (name === "testSuites:appendEvalTurnTrace" && args?.turn) {
          turns.push(args.turn);
        }
        return name === "testSuites:startQuickRunIteration"
          ? { iterationId: "iter-1" }
          : undefined;
      },
    ),
  };
  return { client, turns };
}

let checkpoint: ReturnType<typeof mockEvalCheckpoints>;

beforeEach(() => {
  checkpoint = mockEvalCheckpoints();
  mockLocalEvalInstallation("machine-1");
  vi.spyOn(orgConfig, "resolveOrgProviderRuntimeForTarget").mockResolvedValue({
    runtimeLocation: "cloud",
    providerKey: "anthropic",
  });
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  localVenue.prepare.mockReset();
  localVenue.prepare.mockResolvedValue({
    target: {
      machineId: "machine-1",
      runtimeId: "runtime-1",
      targetId: "target-1",
      workspaceGrantId: "grant-1",
      localSessionId: "local-run-1",
    },
    cleanup: vi.fn(async () => {}),
  });
  assistantTurn.mockReset();
  assistantTurn.mockImplementation(async (opts: RunAssistantTurnOptions) => ({
    ...checkpoint(opts),
    messages: [...opts.messages, { role: "assistant", content: "Done." }],
    turnTrace: { spans: [] },
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Runs one case and returns the turns its trace writes sent. */
async function runEval(
  suiteHostConfig: Record<string, unknown>,
  frozen?: Awaited<ReturnType<typeof preparedRunSkills>>,
  preview?: SuiteRunRecorder,
) {
  const { client, turns } = recordingClient();
  await runEvalSuiteWithAiSdk({
    suiteId: "suite-1",
    runId: preview?.runId ?? null,
    recorder: preview,
    config: {
      tests: [
        {
          title: "Case",
          query: "Write the notes",
          model: MODEL,
          provider: "anthropic",
          selection: ORG_ANTHROPIC,
          runs: 1,
          testCaseId: "case-1",
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Write the notes", expectedToolCalls: [] },
            ...(preview ? [{id: "turn-2", prompt: "Confirm the notes", expectedToolCalls: []}] : []),
          ],
        },
      ],
      environment: { servers: ["srv-1"] },
    },
    modelApiKeys: {},
    convexClient: client as never,
    convexHttpUrl: "https://example.convex.site",
    convexAuthToken: "token",
    mcpClientManager: Object.assign(manager(), await makeServerSkillWire({ active: Boolean(preview) })),
    testCaseId: "case-1",
    orgModelConfigTarget: { projectId: "project-1" },
    harnessRuntimeVenue: preview ? "hosted" : "local",
    suiteHostConfig,
    ...(frozen
      ? {
          pinnedSkillSource: frozen.pinnedSkillSource,
        }
      : {}),
  } as Parameters<typeof runEvalSuiteWithAiSdk>[0]);
  return turns;
}

async function runWithSkills(suiteHostConfig: Record<string, unknown>) {
  const run = await preparedRunSkills();
  return { run, turns: await runEval(suiteHostConfig, run) };
}

describe("an eval run with frozen skills", () => {
  it("runs a harness iteration with its skills on the box and no skill tools", async () => {
    const { turns } = await runWithSkills({ harness: "claude-code" });

    expect(assistantTurn).toHaveBeenCalledTimes(1);
    const options = assistantTurn.mock.calls[0]![0] as {
      harness?: string;
      skillPlan?: TurnSkills;
      tools?: Record<string, unknown>;
    };
    expect(options.harness).toBe("claude-code");
    // The turn carries its plan, which prepares the run's frozen copies for the
    // box. Claude Code takes the captured server skill through MCPJam's tools,
    // so only the other two are written to its box.
    expect(options.skillPlan?.runtime).toEqual({
      kind: "harness",
      harnessId: "claude-code",
    });
    expect(options.skillPlan?.harness).toMatchObject({
      mode: "pinned",
      live: false,
    });
    expect(options.skillPlan?.harness?.skills?.map((skill) => skill.name)).toEqual([
      "release-notes",
      "summarize",
    ]);
    expect(options.skillPlan?.set.serverSkills.map((skill) => skill.ref)).toEqual([
      "docs/search",
    ]);
    expect(Object.keys(options.tools ?? {})).not.toContain("loadSkill");
    expect(
      (turns[0]!.skillsAtTurn as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    ).toEqual(["release-notes", "summarize", "search"]);
  });

  it("hands MCPJam's agent the run's skills as tools and records them", async () => {
    const { turns } = await runWithSkills({});

    expect(assistantTurn).toHaveBeenCalledTimes(1);
    const options = assistantTurn.mock.calls[0]![0] as {
      tools?: Record<string, unknown>;
    };
    expect(Object.keys(options.tools ?? {})).toEqual(
      expect.arrayContaining(["loadSkill", "listSkillFiles", "readSkillFile"]),
    );
    expect(
      (turns[0]!.skillsAtTurn as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    ).toEqual(["release-notes", "summarize", "search"]);
  });

  it("loads an existing MCP server capture and reads its frozen file", async () => {
    const pin = await serverPinWithFile();
    const frozen = await preparedRunSkills([pin]);
    const turns = await runEval({}, frozen);
    const { tools }: RunAssistantTurnOptions = assistantTurn.mock.calls[0]![0];
    const options = { toolCallId: "probe", messages: [], context: {} };
    const name = "docs/search";
    const loaded = await tools.loadSkill?.execute?.({ name }, options);
    expect(loaded).toContain("captured v2");
    expect(loaded).toContain(pin.content);
    expect(
      await tools.readSkillFile?.execute?.(
        { name, path: SERVER_SKILL_FILE.path },
        options,
      ),
    ).toContain(SERVER_SKILL_FILE.content);
    expect(turns[0]?.skillsAtTurn).toEqual([
      expect.objectContaining({
        contentHash: pin.contentHash,
        aggregateHash: pin.aggregateHash,
        serverSkillVersionId: pin.serverSkillVersionId,
      }),
    ]);
  });
});

describe("an eval turn's skill record", () => {
  // A suite without skills and the without-skills arm of an A/B run both
  // freeze an empty set, and an A/B comparison needs to read "ran with none".
  it("records that a run which froze no skills ran with none, on either engine", async () => {
    const frozen = await preparedRunSkills([]);
    for (const suiteHostConfig of [{}, { harness: "claude-code" }]) {
      const turns = await runEval(suiteHostConfig, frozen);
      expect(turns).toHaveLength(1);
      expect(turns[0]!.skillsAtTurn).toEqual([]);
    }
  });

  it("records nothing for a run with no frozen skills to go by", async () => {
    const turns = await runEval({});
    expect(turns).toHaveLength(1);
    expect(turns[0]).not.toHaveProperty("skillsAtTurn");
  });
});

it("records reads only on the prompt that used a live mock skill", async () => {
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.pathname).toBe("/internal/v1/eval-server-skills/evidence");
    writes.push(JSON.parse(String(init.body)));
    return Response.json({status: "stored"});
  }));
  assistantTurn.mockImplementationOnce(async (opts: RunAssistantTurnOptions) => {
    const body = await opts.tools.loadSkill?.execute?.({ uri: SKILL_URI }, {
      toolCallId: "first", messages: [], context: {},
    });
    expect(body).toContain(BODY);
    return { messages: [...opts.messages, { role: "assistant", content: "Done." }],
      turnTrace: { spans: [] }, usage: {inputTokens: 1, outputTokens: 1, totalTokens: 2} };
  });
  const recorder = {
    runId: "run", suiteId: "suite-1", startIteration: vi.fn(async () => "iter"),
    executionAttemptIdFor: () => "attempt", finishIteration: vi.fn(), finalize: vi.fn(),
    previewSkillTarget: {
      enabled: true, serverId: "srv-1", serverName: "Acme", excludedUris: [], turnIndex: 0,
    },
  } satisfies SuiteRunRecorder;
  try {
    await runEval({}, undefined, recorder);
    expect(assistantTurn).toHaveBeenCalledTimes(2);
    const scope = {runId: "run", serverId: "srv-1", iterationId: "iter", executionAttemptId: "attempt", liveSkillsEnabled: true };
    expect(writes).toMatchObject([
      {...scope, evidence: { turnIndex: 0, serverName: "Acme", skills: [{ delivery: "delivered" }], reads: [{status: "verified", uri: SKILL_URI}] }},
      {...scope, evidence: { turnIndex: 1, skills: [{ delivery: "delivered" }], reads: [] }},
    ]);
    expect(JSON.stringify(writes)).not.toContain("Refund politely");
  } finally {
    vi.unstubAllGlobals();
  }
});
