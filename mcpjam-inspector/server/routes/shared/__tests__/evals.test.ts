import { afterEach, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  MAX_TOTAL_LLM_CALLS,
  RunEvalsRequestSchema,
  RunTestCaseRequestSchema,
  assertSuiteRunWithinCap,
  assertBareRerunCasesRunnable,
  buildCapEntriesFromPersistedCases,
  buildUpsertCaseKey,
  probeIdentityKey,
  shouldSkipExecution,
  assertTestCaseRunWithinCap,
  authorEvalSuite,
  buildGithubCheckServerOverride,
  buildManagerKeyToDisplayNameMap,
  fetchRunPinnedSkillsWithRetry,
  filterAndRemapReplayConfigs,
  remapSnapshotServerIdsForAttachment,
  storedSelectionForCaseModel,
  storedLegacySelectionForCaseModel,
  applyCommittedRoutingSelection,
  generateEvalTestsWithManager,
  generateNegativeEvalTestsWithManager,
} from "../evals";
import { WebRouteError } from "../../web/errors";
import { SERVER_TOOL_SNAPSHOT_VERSION } from "../../../utils/export-helpers";

function buildSuiteRequest(overrides?: {
  testCount?: number;
  runs?: number;
}): unknown {
  const testCount = overrides?.testCount ?? 1;
  const runs = overrides?.runs ?? 1;
  return {
    suiteName: "S",
    projectId: "p_1",
    serverIds: ["srv_1"],
    convexAuthToken: "tok",
    tests: Array.from({ length: testCount }, (_, i) => ({
      title: `t${i}`,
      query: "q",
      runs,
      model: "claude-3",
      provider: "anthropic",
      expectedToolCalls: [],
      // One model (prompt) step → one LLM call per case (cap counts prompt steps).
      steps: [{ id: `t${i}-s0`, kind: "prompt", prompt: "q" }],
    })),
  };
}

function buildTestCaseRequest(runs?: number): unknown {
  return {
    testCaseId: "tc_1",
    model: "claude-3",
    provider: "anthropic",
    serverIds: ["srv_1"],
    convexAuthToken: "tok",
    ...(runs === undefined ? {} : { testCaseOverrides: { runs } }),
  };
}

describe("GitHub check server override", () => {
  it("pairs the ephemeral PR server name and project row", () => {
    expect(
      buildGithubCheckServerOverride({
        source: "github_check",
        persistedServerRefs: ["ephemeral-server-id"],
        serverNames: ["gh-check-trigger-1"],
      })
    ).toEqual([
      {
        serverName: "gh-check-trigger-1",
        projectServerId: "ephemeral-server-id",
      },
    ]);
  });

  it("does not override ordinary suite runs", () => {
    expect(
      buildGithubCheckServerOverride({
        source: "ui",
        persistedServerRefs: ["server-id"],
        serverNames: ["server"],
      })
    ).toBeUndefined();
  });

  it("rejects incomplete PR server identity", () => {
    expect(() =>
      buildGithubCheckServerOverride({
        source: "github_check",
        persistedServerRefs: ["server-id"],
      })
    ).toThrow(WebRouteError);
  });
});

describe("RunEvalsRequestSchema environmentId boundary", () => {
  it("accepts AND preserves environmentId (guards the silent-strip failure mode)", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      environmentId: "env_123",
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.environmentId).toBe("env_123");
  });

  it("accepts an environment launch with NO server ids", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      serverIds: [],
      environmentId: "env_123",
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.serverIds).toEqual([]);
  });

  it("still preserves runGroupId alongside environmentId", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      environmentId: "env_123",
      runGroupId: "group-1",
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.runGroupId).toBe("group-1");
  });

  it("accepts AND preserves ephemeralEnvironment", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      environmentId: "env_123",
      ephemeralEnvironment: true,
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.ephemeralEnvironment).toBe(true);
  });
});

describe("RunEvalsRequestSchema runs cap", () => {
  it("accepts runs up to 10", () => {
    const result = RunEvalsRequestSchema.safeParse(
      buildSuiteRequest({ runs: 10 })
    );
    expect(result.success).toBe(true);
  });

  it("rejects runs above 10 at the Zod layer", () => {
    const result = RunEvalsRequestSchema.safeParse(
      buildSuiteRequest({ runs: 11 })
    );
    expect(result.success).toBe(false);
  });

  it("rejects non-positive runs", () => {
    const result = RunEvalsRequestSchema.safeParse(
      buildSuiteRequest({ runs: 0 })
    );
    expect(result.success).toBe(false);
  });

  it("accepts iterationOverride between 1 and 10", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    expect(
      RunEvalsRequestSchema.safeParse({ ...base, iterationOverride: 1 }).success
    ).toBe(true);
    expect(
      RunEvalsRequestSchema.safeParse({ ...base, iterationOverride: 10 })
        .success
    ).toBe(true);
  });

  it("rejects iterationOverride outside [1, 10]", () => {
    const base = buildSuiteRequest() as Record<string, unknown>;
    expect(
      RunEvalsRequestSchema.safeParse({ ...base, iterationOverride: 0 }).success
    ).toBe(false);
    expect(
      RunEvalsRequestSchema.safeParse({ ...base, iterationOverride: 11 })
        .success
    ).toBe(false);
  });

  it("accepts legacy suite tests without steps and derives them from query/expectedToolCalls", () => {
    const base = buildSuiteRequest() as {
      tests: Array<Record<string, unknown>>;
    };
    const [test] = base.tests;
    const { steps: _steps, ...withoutSteps } = test;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      tests: [{ ...withoutSteps, query: "do the thing" }],
    });
    expect(result.success).toBe(true);
    // The boundary transform projects the legacy `query` onto a steps-first
    // contract so the rest of the pipeline only ever sees `steps`.
    const derived = result.success ? result.data.tests[0].steps : [];
    expect(derived).toEqual([
      { id: "step-1-prompt", kind: "prompt", prompt: "do the thing" },
    ]);
  });

  it("derives toolCalledWith asserts from legacy expectedToolCalls", () => {
    const base = buildSuiteRequest() as {
      tests: Array<Record<string, unknown>>;
    };
    const [test] = base.tests;
    const { steps: _steps, ...withoutSteps } = test;
    const result = RunEvalsRequestSchema.safeParse({
      ...base,
      tests: [
        {
          ...withoutSteps,
          query: "weather",
          expectedToolCalls: [{ toolName: "get_weather", arguments: { q: "x" } }],
        },
      ],
    });
    expect(result.success).toBe(true);
    const derived = result.success ? result.data.tests[0].steps : [];
    expect(derived).toEqual([
      { id: "step-1-prompt", kind: "prompt", prompt: "weather" },
      {
        id: "step-1-expect-0",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "get_weather",
          args: { args: { q: "x" } },
        },
      },
    ]);
  });

  it("preserves explicit steps unchanged (no normalization churn)", () => {
    const base = buildSuiteRequest() as {
      tests: Array<Record<string, unknown>>;
    };
    const result = RunEvalsRequestSchema.safeParse(base);
    expect(result.success).toBe(true);
    const steps = result.success ? result.data.tests[0].steps : [];
    expect(steps).toEqual([{ id: "t0-s0", kind: "prompt", prompt: "q" }]);
  });
});

describe("RunEvalsRequestSchema sourceHash", () => {
  it("accepts a lowercase 64-char SHA-256 hex digest", () => {
    const result = RunEvalsRequestSchema.safeParse({
      ...buildSuiteRequest(),
      sourceHash: "a".repeat(64),
    });
    expect(result.success).toBe(true);
    expect(result.success ? result.data.sourceHash : undefined).toBe(
      "a".repeat(64)
    );
  });

  it("refuses uppercase or the wrong length", () => {
    expect(
      RunEvalsRequestSchema.safeParse({
        ...buildSuiteRequest(),
        sourceHash: "A".repeat(64),
      }).success
    ).toBe(false);
    expect(
      RunEvalsRequestSchema.safeParse({
        ...buildSuiteRequest(),
        sourceHash: "a".repeat(63),
      }).success
    ).toBe(false);
  });
});

describe("RunEvalsRequestSchema widget_probe invariant", () => {
  const baseTest = {
    title: "t",
    query: "",
    runs: 1,
    model: "widget-probe",
    provider: "none",
    expectedToolCalls: [],
    steps: [{ id: "s0", kind: "prompt", prompt: "q" }],
  };
  const probeConfig = {
    serverId: "srv-1",
    serverName: "server-1",
    toolName: "show_map",
    arguments: {},
  };
  const withTests = (tests: unknown[]) => ({
    ...(buildSuiteRequest() as Record<string, unknown>),
    tests,
  });

  it("accepts a widget_probe row carrying probeConfig", () => {
    const result = RunEvalsRequestSchema.safeParse(
      withTests([
        {
          ...baseTest,
          caseType: "widget_probe",
          probeConfig,
          steps: [
            {
              id: "s0",
              kind: "toolCall",
              serverName: "server-1",
              toolName: "show_map",
              arguments: {},
            },
          ],
        },
      ])
    );
    expect(result.success).toBe(true);
  });

  it("rejects a widget_probe row without probeConfig (cap-bypass guard)", () => {
    // Cap math exempts rows by caseType alone while the runner only forks
    // off the LLM path when probeConfig is also present — without this
    // rejection the row would run as a cap-exempt LLM case.
    const result = RunEvalsRequestSchema.safeParse(
      withTests([
        {
          ...baseTest,
          model: "claude-3",
          provider: "anthropic",
          caseType: "widget_probe",
        },
      ])
    );
    expect(result.success).toBe(false);
  });

  it("rejects stray probeConfig on a prompt row", () => {
    const result = RunEvalsRequestSchema.safeParse(
      withTests([
        {
          ...baseTest,
          model: "claude-3",
          provider: "anthropic",
          query: "q",
          probeConfig,
        },
      ])
    );
    expect(result.success).toBe(false);
  });
});

describe("RunTestCaseRequestSchema runs cap", () => {
  it("accepts testCaseOverrides.runs up to 10", () => {
    const result = RunTestCaseRequestSchema.safeParse(buildTestCaseRequest(10));
    expect(result.success).toBe(true);
  });

  it("rejects testCaseOverrides.runs above 10", () => {
    const result = RunTestCaseRequestSchema.safeParse(buildTestCaseRequest(11));
    expect(result.success).toBe(false);
  });

  it("allows omitted testCaseOverrides (single-run default)", () => {
    const result = RunTestCaseRequestSchema.safeParse(buildTestCaseRequest());
    expect(result.success).toBe(true);
  });

  it("preserves namedHostId for single-case runs", () => {
    const req = RunTestCaseRequestSchema.parse({
      ...(buildTestCaseRequest() as Record<string, unknown>),
      namedHostId: "host-mcpjam",
    });
    expect(req.namedHostId).toBe("host-mcpjam");
  });
});

describe("RunTestCaseRequestSchema hostConfigOverride.mcpProfile", () => {
  const withProfile = (mcpProfile: unknown) => ({
    ...(buildTestCaseRequest() as Record<string, unknown>),
    hostConfigOverride: { hostStyle: "claude", mcpProfile },
  });

  it("rejects a malformed apps profile before the run starts", () => {
    expect(
      RunTestCaseRequestSchema.safeParse(withProfile({ apps: null })).success
    ).toBe(false);
    expect(
      RunTestCaseRequestSchema.safeParse(
        withProfile({ apps: { mcpAppsOverrides: { serverResources: "yes" } } })
      ).success
    ).toBe(false);
  });

  it("accepts a valid profile and keeps unrelated keys", () => {
    const profile = {
      apps: { mcpAppsOverrides: { serverResources: false }, extra: 1 },
      tools: { anything: true },
    };
    const req = RunTestCaseRequestSchema.parse(withProfile(profile));
    expect(req.hostConfigOverride?.mcpProfile).toEqual(profile);
  });
});

describe("assertSuiteRunWithinCap", () => {
  it("passes when total LLM calls is within the cap", () => {
    const req = RunEvalsRequestSchema.parse(
      buildSuiteRequest({ testCount: 10, runs: 10 })
    );
    expect(() => assertSuiteRunWithinCap(req)).not.toThrow();
  });

  it(`rejects when total exceeds ${MAX_TOTAL_LLM_CALLS}`, () => {
    const req = RunEvalsRequestSchema.parse(
      buildSuiteRequest({ testCount: 10, runs: 10 })
    );
    try {
      assertSuiteRunWithinCap(req, 4); // 10 × 10 × 4 = 400 > 300
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebRouteError);
      expect((err as WebRouteError).status).toBe(400);
      expect((err as WebRouteError).details?.cap).toBe(MAX_TOTAL_LLM_CALLS);
      expect((err as WebRouteError).details?.totalCalls).toBe(400);
    }
  });

  it(`accepts exactly ${MAX_TOTAL_LLM_CALLS}`, () => {
    const req = RunEvalsRequestSchema.parse(
      buildSuiteRequest({ testCount: 10, runs: 10 })
    );
    expect(() => assertSuiteRunWithinCap(req, 3)).not.toThrow();
  });

  it("uses iterationOverride for cap math instead of per-test runs", () => {
    // 31 cases × runs=1 each is well under the cap, but with
    // iterationOverride=10 the actual call count is 310 — must trip the cap.
    const base = buildSuiteRequest({ testCount: 31, runs: 1 }) as Record<
      string,
      unknown
    >;
    const req = RunEvalsRequestSchema.parse({
      ...base,
      iterationOverride: 10,
    });
    try {
      assertSuiteRunWithinCap(req);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebRouteError);
      expect((err as WebRouteError).details?.totalCalls).toBe(310);
    }
  });

  it("multiplies model (prompt) steps when counting LLM calls", () => {
    // 151 multi-turn cases × runs=1 × 3 prompt steps each = 453 LLM calls —
    // would bypass the cap if only `runs` was summed.
    const base = buildSuiteRequest({ testCount: 151, runs: 1 }) as {
      tests: Array<Record<string, unknown>>;
    } & Record<string, unknown>;
    const promptStep = (id: string) => ({ id, kind: "prompt", prompt: "p" });
    base.tests = base.tests.map((t) => ({
      ...t,
      steps: [promptStep("a"), promptStep("b"), promptStep("c")],
    }));
    const req = RunEvalsRequestSchema.parse(base);
    try {
      assertSuiteRunWithinCap(req);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebRouteError);
      expect((err as WebRouteError).details?.totalCalls).toBe(453);
    }
  });
});

describe("assertTestCaseRunWithinCap", () => {
  it("passes for default (1 call)", () => {
    const req = RunTestCaseRequestSchema.parse(buildTestCaseRequest());
    expect(() => assertTestCaseRunWithinCap(req)).not.toThrow();
  });

  it("rejects beyond cap when a config count multiplier pushes it over", () => {
    const req = RunTestCaseRequestSchema.parse(buildTestCaseRequest(10));
    // 10 iterations × 31 configs > 300
    expect(() => assertTestCaseRunWithinCap(req, 31)).toThrowError(
      WebRouteError
    );
  });

  it("counts persisted model steps when no override is sent", () => {
    // runs=10 override, no steps override, persisted case has 31 prompt
    // steps → 310 LLM calls, must trip the cap. Without passing
    // `resolved.modelStepCount` the guard would see 10 × 1 = 10.
    const req = RunTestCaseRequestSchema.parse(buildTestCaseRequest(10));
    try {
      assertTestCaseRunWithinCap(req, 1, { modelStepCount: 31 });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebRouteError);
      expect((err as WebRouteError).details?.totalCalls).toBe(310);
    }
  });

  it("override steps win over persisted count", () => {
    const base = buildTestCaseRequest(10) as Record<string, unknown>;
    const req = RunTestCaseRequestSchema.parse({
      ...base,
      testCaseOverrides: {
        ...(base.testCaseOverrides as Record<string, unknown>),
        steps: [
          { id: "a", kind: "prompt", prompt: "p" },
          { id: "b", kind: "prompt", prompt: "p" },
        ],
      },
    });
    // 10 × 2 = 20, well within cap — persisted 999 steps are ignored.
    expect(() =>
      assertTestCaseRunWithinCap(req, 1, { modelStepCount: 999 })
    ).not.toThrow();
  });
});

function makeManagerStub(
  serverIds: string[],
  overrides?: Partial<MCPClientManager>,
): MCPClientManager {
  return {
    listServers: () => serverIds,
    ...overrides,
  } as unknown as MCPClientManager;
}

describe("buildUpsertCaseKey (probe/prompt dedupe identity)", () => {
  const probe = (overrides?: {
    title?: string;
    serverId?: string;
    toolName?: string;
  }) => ({
    title: overrides?.title ?? "Render check",
    query: "",
    caseType: "widget_probe" as const,
    probeConfig: {
      serverId: overrides?.serverId ?? "srv-1",
      serverName: "server-1",
      toolName: overrides?.toolName ?? "show_map",
      arguments: {},
    },
  });

  it("keeps the historical title+query key for prompt rows", () => {
    expect(buildUpsertCaseKey({ title: "Case A", query: "do the thing" })).toBe(
      "Case A-do the thing"
    );
  });

  it("merges the per-model fan-out rows of one prompt case", () => {
    expect(buildUpsertCaseKey({ title: "Case A", query: "q" })).toBe(
      buildUpsertCaseKey({ title: "Case A", query: "q" })
    );
  });

  it("never collides a probe with a prompt row sharing title and empty query", () => {
    expect(buildUpsertCaseKey(probe())).not.toBe(
      buildUpsertCaseKey({ title: "Render check", query: "" })
    );
  });

  it("keeps same-titled probes of different tools distinct", () => {
    expect(buildUpsertCaseKey(probe({ toolName: "show_map" }))).not.toBe(
      buildUpsertCaseKey(probe({ toolName: "show_weather" }))
    );
  });

  it("keeps same-titled probes of different servers distinct", () => {
    expect(buildUpsertCaseKey(probe({ serverId: "srv-1" }))).not.toBe(
      buildUpsertCaseKey(probe({ serverId: "srv-2" }))
    );
  });

  it("treats the same probe identity as one case", () => {
    expect(buildUpsertCaseKey(probe())).toBe(buildUpsertCaseKey(probe()));
  });

  it("a crafted title cannot forge another probe's identity", () => {
    // Title embedding the other probe's tail must not collide thanks to
    // the NUL separator.
    const forged = probeIdentityKey({
      title: "Render check srv-1 show_map",
      probeConfig: { serverId: "", serverName: "", toolName: "" } as any,
    });
    expect(forged).not.toBe(probeIdentityKey(probe()));
  });
});

describe("buildManagerKeyToDisplayNameMap", () => {
  it("maps each manager key to its parallel display name", () => {
    const manager = makeManagerStub(["p170sbx_convex_id"]);
    const map = buildManagerKeyToDisplayNameMap(
      manager,
      ["p170sbx_convex_id"],
      ["Excalidraw (App)"]
    );
    expect(map.get("p170sbx_convex_id")).toBe("Excalidraw (App)");
  });

  it("returns an empty map when serverNames is absent or length-mismatched", () => {
    const manager = makeManagerStub(["srv_1", "srv_2"]);
    expect(
      buildManagerKeyToDisplayNameMap(manager, ["srv_1", "srv_2"], undefined)
        .size
    ).toBe(0);
    expect(
      buildManagerKeyToDisplayNameMap(manager, ["srv_1", "srv_2"], ["A"]).size
    ).toBe(0);
  });

  it("falls back to case-insensitive manager key match", () => {
    const manager = makeManagerStub(["Excalidraw"]);
    const map = buildManagerKeyToDisplayNameMap(
      manager,
      ["EXCALIDRAW"],
      ["Excalidraw (App)"]
    );
    expect(map.get("Excalidraw")).toBe("Excalidraw (App)");
  });

  it("skips entries whose manager key is not currently connected", () => {
    const manager = makeManagerStub(["srv_present"]);
    const map = buildManagerKeyToDisplayNameMap(
      manager,
      ["srv_present", "srv_disconnected"],
      ["Present", "Missing"]
    );
    expect(map.size).toBe(1);
    expect(map.get("srv_present")).toBe("Present");
  });
});

describe("remapSnapshotServerIdsForAttachment", () => {
  const snapshot = {
    version: SERVER_TOOL_SNAPSHOT_VERSION,
    capturedAt: 1_700_000_000_000,
    servers: [
      { serverId: "manager-key-1", tools: [] },
      { serverId: "manager-key-2", tools: [] },
    ],
  };

  it("rewrites snapshot.serverId from manager key to display name", () => {
    const remapped = remapSnapshotServerIdsForAttachment(
      snapshot,
      new Map([
        ["manager-key-1", "Excalidraw (App)"],
        ["manager-key-2", "Notion"],
      ])
    );
    expect(remapped.servers.map((s) => s.serverId)).toEqual([
      "Excalidraw (App)",
      "Notion",
    ]);
  });

  it("is a no-op when the map is empty (standalone path)", () => {
    const remapped = remapSnapshotServerIdsForAttachment(snapshot, new Map());
    expect(remapped).toBe(snapshot);
  });

  it("leaves unmapped servers untouched", () => {
    const remapped = remapSnapshotServerIdsForAttachment(
      snapshot,
      new Map([["manager-key-1", "Excalidraw (App)"]])
    );
    expect(remapped.servers.map((s) => s.serverId)).toEqual([
      "Excalidraw (App)",
      "manager-key-2",
    ]);
  });
});

describe("filterAndRemapReplayConfigs", () => {
  it("filters unrelated servers and remaps stored server ids", () => {
    expect(
      filterAndRemapReplayConfigs(
        [
          {
            serverId: "srv_asana",
            url: "https://asana.example/mcp",
            accessToken: "at_123",
          },
          {
            serverId: "srv_github",
            url: "https://github.example/mcp",
            accessToken: "at_456",
          },
        ],
        ["srv_asana"],
        ["asana"]
      )
    ).toEqual([
      {
        serverId: "asana",
        url: "https://asana.example/mcp",
        accessToken: "at_123",
      },
    ]);
  });

  it("never stores a connection whose credential the backend delivered", () => {
    const configs = {
      srv_asana: {
        url: "https://asana.example/mcp",
        credentialSource: "mcpjam-backend" as const,
      },
      srv_github: { url: "https://github.example/mcp" },
    };
    expect(
      filterAndRemapReplayConfigs(
        [
          {
            serverId: "srv_asana",
            url: "https://asana.example/mcp",
            accessToken: "tok_EFTW41_SECRET_replay",
          },
          { serverId: "srv_github", url: "https://github.example/mcp" },
        ],
        ["srv_asana", "srv_github"],
        ["asana", "github"],
        (serverId) => configs[serverId as keyof typeof configs],
      ),
    ).toEqual([{ serverId: "github", url: "https://github.example/mcp" }]);
  });
});

describe("buildCapEntriesFromPersistedCases (bare suite reruns)", () => {
  it("fans out one cap entry per case x model with runs and prompt turns", () => {
    const entries = buildCapEntriesFromPersistedCases([
      {
        title: "Multi-model",
        runs: 3,
        models: [
          { model: "a", provider: "p1" },
          { model: "b", provider: "p2" },
        ],
        steps: [
          { id: "t1", kind: "prompt", prompt: "one" },
          { id: "t2", kind: "prompt", prompt: "two" },
        ],
      },
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0].runs).toBe(3);
    expect(entries[0].steps).toHaveLength(2);
    // 2 models x 3 runs x 2 prompt steps = 12 LLM calls
    expect(() =>
      assertSuiteRunWithinCap({ tests: entries } as never)
    ).not.toThrow();
  });

  it("uses one cap entry per case for environment-backed runs", () => {
    const entries = buildCapEntriesFromPersistedCases(
      [
        {
          title: "Environment model",
          runs: 2,
          models: [
            { model: "a", provider: "p1" },
            { model: "b", provider: "p2" },
          ],
          steps: [{ id: "t1", kind: "prompt", prompt: "one" }],
        },
      ],
      { environmentBacked: true }
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].runs).toBe(2);
  });

  it("counts model-less prompt cases once (suite-default substitution)", () => {
    const entries = buildCapEntriesFromPersistedCases([
      { title: "No models", runs: 2, models: [] },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].runs).toBe(2);
    expect(entries[0].steps).toMatchObject([
      { id: "legacy-cap-prompt", kind: "prompt", prompt: "" },
    ]);
  });

  it("counts legacy persisted cases without steps as one prompt step", () => {
    const cases = Array.from({ length: 31 }, (_, i) => ({
      title: `legacy-${i}`,
      runs: 10,
      models: [{ model: "m", provider: "p" }],
    }));
    const entries = buildCapEntriesFromPersistedCases(cases);
    expect(entries[0].steps).toMatchObject([
      { id: "legacy-cap-prompt", kind: "prompt", prompt: "" },
    ]);
    expect(() => assertSuiteRunWithinCap({ tests: entries } as never)).toThrow(
      WebRouteError
    );
  });

  it("derives steps from legacy promptTurns so multi-turn cases aren't under-counted", () => {
    // A pre-migration case with N model turns must count N LLM calls, not 1 —
    // otherwise a multi-turn legacy suite slips past MAX_TOTAL_LLM_CALLS.
    const entries = buildCapEntriesFromPersistedCases([
      {
        title: "legacy multi-turn",
        runs: 1,
        models: [{ model: "m", provider: "p" }],
        promptTurns: [
          { id: "turn-1", prompt: "one" },
          { id: "turn-2", prompt: "two" },
        ],
      },
    ]);
    const promptSteps = entries[0].steps.filter((s) => s.kind === "prompt");
    expect(promptSteps).toHaveLength(2);
    expect(entries[0].steps).not.toMatchObject([{ id: "legacy-cap-prompt" }]);
  });

  it("derives steps from legacy advancedConfig.promptTurns too", () => {
    // The oldest cases stored turns under advancedConfig.promptTurns (no
    // top-level field); they must still count every model turn.
    const entries = buildCapEntriesFromPersistedCases([
      {
        title: "legacy advancedConfig multi-turn",
        runs: 1,
        models: [{ model: "m", provider: "p" }],
        advancedConfig: {
          promptTurns: [
            { id: "turn-1", prompt: "one" },
            { id: "turn-2", prompt: "two" },
          ],
        },
      },
    ]);
    const promptSteps = entries[0].steps.filter((s) => s.kind === "prompt");
    expect(promptSteps).toHaveLength(2);
    expect(entries[0].steps).not.toMatchObject([{ id: "legacy-cap-prompt" }]);
  });

  it("excludes model-free (toolCall-only) cases from the cap reducer", () => {
    const entries = buildCapEntriesFromPersistedCases([
      {
        title: "Probe",
        runs: 10,
        steps: [
          {
            id: "s0",
            kind: "toolCall",
            serverName: "srv",
            toolName: "show_map",
            arguments: {},
          },
        ],
      },
    ]);
    expect(entries).toHaveLength(1);
    // No prompt step → zero model calls, so a high `runs` doesn't trip the cap.
    expect(() =>
      assertSuiteRunWithinCap({ tests: entries } as never)
    ).not.toThrow();
  });

  it("treats legacy widget_probe cases (caseType + probeConfig, no steps) as model-free", () => {
    // Pre-steps render checks are model-free: derive the probe's toolCall step
    // so they count 0 LLM calls, even highly iterated, instead of being
    // over-counted as a prompt placeholder and tripping the cap.
    const entries = buildCapEntriesFromPersistedCases([
      {
        title: "Legacy probe",
        runs: 10,
        caseType: "widget_probe",
        probeConfig: {
          serverId: "srv-1",
          serverName: "server-1",
          toolName: "show_map",
          arguments: {},
        },
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].steps.some((s) => s.kind === "prompt")).toBe(false);
    expect(() =>
      assertSuiteRunWithinCap({ tests: entries } as never)
    ).not.toThrow();
  });

  it("a persisted suite over the cap is rejected (the scheduled-run gap)", () => {
    // 31 cases x 1 model x 10 runs x 1 prompt step = 310 > 300
    const cases = Array.from({ length: 31 }, (_, i) => ({
      title: `case-${i}`,
      runs: 10,
      models: [{ model: "m", provider: "p" }],
      steps: [{ id: `case-${i}-s0`, kind: "prompt" as const, prompt: "q" }],
    }));
    const entries = buildCapEntriesFromPersistedCases(cases);
    expect(() => assertSuiteRunWithinCap({ tests: entries } as never)).toThrow(
      WebRouteError
    );
  });
});

describe("assertBareRerunCasesRunnable (bare suite reruns)", () => {
  it("accepts cases with per-case models", () => {
    expect(() =>
      assertBareRerunCasesRunnable([
        { title: "A", models: [{ model: "m", provider: "p" }] },
      ])
    ).not.toThrow();
  });

  it("accepts a legacy model/provider case (no models array)", () => {
    expect(() =>
      assertBareRerunCasesRunnable([
        { title: "Legacy", model: "m", provider: "p" },
      ])
    ).not.toThrow();
  });

  it("accepts model-free (toolCall-only) cases (no model expected)", () => {
    expect(() =>
      assertBareRerunCasesRunnable([
        {
          title: "Probe",
          steps: [
            {
              id: "s0",
              kind: "toolCall",
              serverName: "srv",
              toolName: "show_map",
              arguments: {},
            },
          ],
        },
      ])
    ).not.toThrow();
  });

  it("accepts null / empty case lists", () => {
    expect(() => assertBareRerunCasesRunnable(null)).not.toThrow();
    expect(() => assertBareRerunCasesRunnable([])).not.toThrow();
  });

  it("rejects a model-less prompt case (would be silently dropped)", () => {
    expect(() =>
      assertBareRerunCasesRunnable([{ title: "Default-only", models: [] }])
    ).toThrow(WebRouteError);
  });

  it("rejects a partial suite and names every offending case", () => {
    let captured: WebRouteError | undefined;
    try {
      assertBareRerunCasesRunnable([
        { title: "Runs", models: [{ model: "m", provider: "p" }] },
        { title: "Default-only-1", models: [] },
        { title: "Default-only-2" },
      ]);
    } catch (error) {
      captured = error as WebRouteError;
    }
    expect(captured).toBeInstanceOf(WebRouteError);
    expect(captured!.message).toContain("Default-only-1");
    expect(captured!.message).toContain("Default-only-2");
    expect(captured!.message).not.toContain("Runs");
    expect(captured!.details?.unrunnableCases).toEqual([
      "Default-only-1",
      "Default-only-2",
    ]);
  });

  it("labels an untitled offending case rather than dropping it from the message", () => {
    expect(() => assertBareRerunCasesRunnable([{ models: [] }])).toThrow(
      /\(untitled\)/
    );
  });
});

describe("fetchRunPinnedSkillsWithRetry (strict pin fetch)", () => {
  const pin = {
    name: "pdf",
    description: "d",
    content: "c",
    contentHash: "hash",
  };
  const noSleep = async () => {};

  it("returns the mapped pinned skills on first success", async () => {
    const query = async () => ({ pinnedSkills: [pin] });
    const result = await fetchRunPinnedSkillsWithRetry(
      { query },
      "run_1",
      noSleep
    );
    expect(result).toEqual([pin]);
  });

  it("returns undefined when the run has no pins (no retry)", async () => {
    let calls = 0;
    const query = async () => {
      calls += 1;
      return { pinnedSkills: [] };
    };
    const result = await fetchRunPinnedSkillsWithRetry(
      { query },
      "run_1",
      noSleep
    );
    expect(result).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("retries transient failures with backoff and succeeds", async () => {
    let calls = 0;
    const delays: number[] = [];
    const query = async () => {
      calls += 1;
      if (calls < 3) throw new Error("convex blip");
      return { pinnedSkills: [pin] };
    };
    const result = await fetchRunPinnedSkillsWithRetry(
      { query },
      "run_1",
      async (ms) => {
        delays.push(ms);
      }
    );
    expect(result).toEqual([pin]);
    expect(calls).toBe(3);
    expect(delays).toEqual([250, 1000]);
  });

  it("THROWS after 3 failed attempts instead of degrading to no skills", async () => {
    let calls = 0;
    const query = async () => {
      calls += 1;
      throw new Error("convex down");
    };
    await expect(
      fetchRunPinnedSkillsWithRetry({ query }, "run_1", noSleep)
    ).rejects.toThrow(/pinned skills after 3 attempts/);
    expect(calls).toBe(3);
  });
});

describe("shouldSkipExecution", () => {
  it("skips a replay of a run that already finished", () => {
    // The one case with a single right answer: the run is done, its results
    // are recorded, and executing again would repeat every case and bill for
    // it — the double-spend the caller sent a key to prevent.
    for (const status of ["completed", "failed", "cancelled", "timed_out"]) {
      expect(shouldSkipExecution({ deduped: true, status })).toBe(true);
    }
  });

  it("does not start another executor for an in-flight replay", () => {
    for (const status of ["pending", "running", "grading", undefined]) {
      expect(shouldSkipExecution({ deduped: true, status })).toBe(true);
    }
  });

  it("skips a replay in flight when its server failed the preflight", () => {
    // Resuming would run every iteration against a server that cannot list
    // its tools, fail the run, and race whichever worker is still driving it.
    for (const status of ["running", "pending"]) {
      expect(
        shouldSkipExecution({ deduped: true, status, serverUnreachable: true })
      ).toBe(true);
    }
  });

  it("executes a fresh start, whatever its status says", () => {
    expect(shouldSkipExecution({ deduped: false, status: "running" })).toBe(
      false
    );
    // A fresh start reporting a terminal status is nonsense, but it must not
    // be read as licence to skip: `deduped` is the field that decides.
    expect(shouldSkipExecution({ deduped: false, status: "completed" })).toBe(
      false
    );
  });

  it("executes when the backend does not report a replay at all", () => {
    // Deploy skew. An older backend's silence is UNKNOWN, not "fresh" and not
    // "replayed" — and unknown must never start refusing to run work.
    expect(shouldSkipExecution({})).toBe(false);
    expect(shouldSkipExecution({ status: "completed" })).toBe(false);
  });
});

/**
 * A plain rerun must not WRITE the suite.
 *
 * `authorEvalSuite` used to call `testSuites:updateTestSuite` on every launch
 * that had a suite id. On a bare rerun that call carried nothing — no name, no
 * description, and (by the snapshot rule above it) no environment — so it was a
 * mutation whose entire argument list was `undefined`.
 *
 * Harmless while every suite was writable. Not harmless once a suite managed by
 * CI refuses suite edits: it would make EVERY rerun of such a suite fail on a
 * write it never needed to make, and running a CI-owned suite is precisely what
 * the read-only lock is meant to keep working.
 */
describe("authorEvalSuite — the suite write a rerun does not need", () => {
  function fakeConvex(overrides: Record<string, unknown> = {}) {
    const mutations: Array<{ fn: string; args: any }> = [];
    const client = {
      mutation: async (fn: string, args: any) => {
        mutations.push({ fn, args });
        return { _id: "suite_1" };
      },
      query: async (fn: string) => {
        if (fn === "testSuites:listTestCases") return [];
        return null;
      },
      ...overrides,
    };
    return { client, mutations };
  }

  const BASE = {
    tests: [] as never[],
    resolvedServerIds: ["s1"],
    persistedServerRefs: ["s1"],
    serverNames: ["alpha"],
    projectId: "p1",
    suiteId: "suite_1",
    suiteName: undefined,
    suiteDescription: undefined,
    passCriteria: undefined,
  };

  it("issues no updateTestSuite for a plain rerun", async () => {
    const { client, mutations } = fakeConvex();
    await authorEvalSuite({
      ...BASE,
      convexClient: client as never,
      suiteRerun: true,
      refreshSnapshot: undefined,
    });
    expect(mutations.map((m) => m.fn)).not.toContain(
      "testSuites:updateTestSuite"
    );
  });

  it("creates an inline suite with the resolved host attachments", async () => {
    const { client, mutations } = fakeConvex();
    const hostAttachments = [
      { namedHostId: "host-1", selectedServerIds: ["s1"] },
    ];
    await authorEvalSuite({
      ...BASE,
      suiteId: null,
      suiteName: "Inline",
      convexClient: client as never,
      hostAttachments,
      suiteRerun: false,
      refreshSnapshot: false,
    });
    expect(
      mutations.find((mutation) => mutation.fn === "testSuites:createTestSuite")
        ?.args,
    ).toMatchObject({ hostAttachments });
  });

  it("creates an environment suite when the backend can and one environment is pinned", async () => {
    const { client, mutations } = fakeConvex({
      query: async (fn: string) =>
        fn === "projectEnvironments:getCapabilities"
          ? { createSuiteWithEnvironments: true }
          : null,
    });
    await authorEvalSuite({
      ...BASE,
      suiteId: null,
      suiteName: "Inline",
      convexClient: client as never,
      hostAttachments: [{ namedHostId: "host-1", selectedServerIds: ["s1"] }],
      suiteRerun: false,
      refreshSnapshot: false,
    });
    const created = mutations.find(
      (mutation) => mutation.fn === "testSuites:createTestSuite",
    )?.args;
    expect(created.environmentTargets).toEqual([
      { hostId: "host-1", serverIds: ["s1"] },
    ]);
    expect(created).not.toHaveProperty("hostAttachments");
    expect(created).not.toHaveProperty("environment");
  });

  it("keeps the legacy create when two clients would need an environment choice", async () => {
    const { client, mutations } = fakeConvex({
      query: async (fn: string) =>
        fn === "projectEnvironments:getCapabilities"
          ? { createSuiteWithEnvironments: true }
          : null,
    });
    const hostAttachments = [
      { namedHostId: "host-1", selectedServerIds: ["s1"] },
      { namedHostId: "host-2", selectedServerIds: ["s1"] },
    ];
    await authorEvalSuite({
      ...BASE,
      suiteId: null,
      suiteName: "Inline",
      convexClient: client as never,
      hostAttachments,
      suiteRerun: false,
      refreshSnapshot: false,
    });
    const created = mutations.find(
      (mutation) => mutation.fn === "testSuites:createTestSuite",
    )?.args;
    expect(created).toMatchObject({ hostAttachments });
    expect(created).not.toHaveProperty("environmentTargets");
  });

  it("still writes the suite when the caller asked to refresh the snapshot", async () => {
    const { client, mutations } = fakeConvex();
    await authorEvalSuite({
      ...BASE,
      convexClient: client as never,
      suiteRerun: true,
      refreshSnapshot: true,
    });
    // This one really does rewrite the suite's persisted configuration, which
    // is the drift a CI-owned suite is right to refuse.
    const write = mutations.find(
      (m) => m.fn === "testSuites:updateTestSuite"
    );
    expect(write?.args).toMatchObject({
      suiteId: "suite_1",
      refreshHostConfigFromEnvironment: true,
    });
  });

  it("still writes the suite on a non-rerun launch", async () => {
    const { client, mutations } = fakeConvex();
    await authorEvalSuite({
      ...BASE,
      convexClient: client as never,
      suiteRerun: false,
      refreshSnapshot: undefined,
    });
    const write = mutations.find(
      (m) => m.fn === "testSuites:updateTestSuite"
    );
    expect(write?.args?.environment).toBeDefined();
  });

  it("ignores the name and description a rerun echoes back", async () => {
    const { client, mutations } = fakeConvex();
    await authorEvalSuite({
      ...BASE,
      convexClient: client as never,
      // What the web client actually sends on a rerun: the suite's own name
      // and description, read off the row it is looking at. Writing them back
      // stores what is already stored — and on a CI-owned suite it is the
      // difference between a rerun that works and a 409.
      suiteName: "Billing smoke",
      suiteDescription: "Nightly",
      suiteRerun: true,
      refreshSnapshot: undefined,
    });
    expect(mutations.map((m) => m.fn)).not.toContain(
      "testSuites:updateTestSuite"
    );
  });

  it("writes a name and description on a non-rerun launch", async () => {
    const { client, mutations } = fakeConvex();
    await authorEvalSuite({
      ...BASE,
      convexClient: client as never,
      suiteName: "Billing smoke",
      suiteDescription: "Nightly",
      suiteRerun: false,
      refreshSnapshot: undefined,
    });
    // Renaming has its own route; this is the authoring path, where the name
    // arrives with the tests that define the suite.
    const write = mutations.find(
      (m) => m.fn === "testSuites:updateTestSuite"
    );
    expect(write?.args).toMatchObject({
      suiteId: "suite_1",
      name: "Billing smoke",
      description: "Nightly",
    });
  });
});

describe("stored legacy selections on case entries", () => {
  const legacy = { source: "legacy", modelId: "llama3", provider: "ollama" };

  it("reads a stored legacy entry as legacy, never as a full selection", () => {
    const testCase = { models: [{ model: "llama3", provider: "ollama", selection: legacy }] };
    expect(storedSelectionForCaseModel(testCase, "llama3", "ollama")).toBeUndefined();
    expect(
      storedLegacySelectionForCaseModel(testCase, "llama3", "ollama"),
    ).toEqual(legacy);
  });

  it("an unlabelled entry has neither", () => {
    const testCase = { models: [{ model: "llama3", provider: "ollama" }] };
    expect(
      storedLegacySelectionForCaseModel(testCase, "llama3", "ollama"),
    ).toBeUndefined();
  });
});

describe("applyCommittedRoutingSelection (environment quick run)", () => {
  const hosted = {
    modelId: "openai/gpt-5",
    source: "hosted" as const,
    fallback: { provider: "none" as const, model: "none" as const },
  };

  it("the committed host config's selection wins when it is for the committed model", () => {
    const test: Record<string, any> = { model: "openai/gpt-5", provider: "openai" };
    applyCommittedRoutingSelection(test as never, { modelSelection: hosted });
    expect(test.selection).toEqual(hosted);
    expect(test.legacySelection).toBeUndefined();
  });

  it("a committed STORED legacy selection becomes the case's legacySelection", () => {
    const test: Record<string, any> = {
      model: "openai/gpt-5",
      provider: "openai",
      selection: hosted,
    };
    applyCommittedRoutingSelection(test as never, {
      modelSelection: { source: "legacy", modelId: "openai/gpt-5" },
    });
    expect(test.selection).toBeUndefined();
    expect(test.legacySelection).toEqual({ source: "legacy", modelId: "openai/gpt-5" });
  });

  it("keeps the case entry's own selection only while it is for the committed model", () => {
    const kept: Record<string, any> = { model: "openai/gpt-5", provider: "openai", selection: hosted };
    applyCommittedRoutingSelection(kept as never, {});
    expect(kept.selection).toEqual(hosted);

    const moved: Record<string, any> = {
      model: "anthropic/claude-haiku-4.5",
      provider: "anthropic",
      selection: hosted,
    };
    applyCommittedRoutingSelection(moved as never, {});
    // The environment runs a different model: no selection, today's path.
    expect(moved.selection).toBeUndefined();
    expect(moved.legacySelection).toBeUndefined();
  });
});

describe("storedSelectionForCaseModel", () => {
  const openai = {
    modelId: "openai/gpt-5.1",
    source: "org",
    connectionRef: { kind: "orgProvider", id: "conn_openai" },
    fallback: { provider: "none", model: "none" },
  };
  const azure = {
    modelId: "openai/gpt-5.1",
    source: "org",
    connectionRef: { kind: "orgProvider", id: "conn_azure" },
    nativeModelId: "prod-gpt51",
    fallback: { provider: "none", model: "none" },
  };
  const testCase = {
    models: [
      { model: "gpt-5.1", provider: "openai", selection: openai },
      { model: "gpt-5.1", provider: "azure", selection: azure },
    ],
  };

  it("takes the entry of the requested provider when a model id repeats", () => {
    expect(
      storedSelectionForCaseModel(testCase, "gpt-5.1", "azure"),
    ).toMatchObject({ connectionRef: { id: "conn_azure" } });
    expect(
      storedSelectionForCaseModel(testCase, "gpt-5.1", "openai"),
    ).toMatchObject({ connectionRef: { id: "conn_openai" } });
  });

  it("returns nothing for a provider the case does not list", () => {
    expect(
      storedSelectionForCaseModel(testCase, "gpt-5.1", "anthropic"),
    ).toBeUndefined();
  });

  it("matches an entry saved without a provider on the model alone", () => {
    expect(
      storedSelectionForCaseModel(
        { models: [{ model: "gpt-5.1", selection: openai }] },
        "gpt-5.1",
        "openai",
      ),
    ).toMatchObject({ connectionRef: { id: "conn_openai" } });
  });
});

describe("generateEvalTestsWithManager", () => {
  it("names the failing server and error when every selected server fails tool listing", async () => {
    const clientManager = makeManagerStub(["srv_broken"], {
      getConnectionStatus: () => "connected",
      listTools: async () => {
        throw new Error("HTTP 502 Bad Gateway");
      },
      getServerConfig: () => undefined,
      getServerCapabilities: () => undefined,
      getServerVersion: () => undefined,
      getInitializationInfo: () => undefined,
    });

    await expect(
      generateEvalTestsWithManager(clientManager, {
        serverIds: ["srv_broken"],
        serverNames: ["broken-mcp"],
        convexAuthToken: "tok",
        generationOptions: { toolCoverage: "read-only" },
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: "SERVER_UNREACHABLE",
      message: expect.stringContaining(
        "Couldn't list tools from broken-mcp: HTTP 502 Bad Gateway",
      ),
    });
  });
});

describe.each([
  ["generateEvalTestsWithManager", generateEvalTestsWithManager],
  ["generateNegativeEvalTestsWithManager", generateNegativeEvalTestsWithManager],
])("%s with a server that has no tools", (_name, generate) => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const run = (resources: object[]) => {
    vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
    vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
    const fetch = vi.fn(async (..._args: unknown[]) =>
      Response.json({ ok: true, tests: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const manager = makeManagerStub(["srv_docs"], {
      getConnectionStatus: () => "connected",
      getServerConfig: () => undefined,
      listTools: async () => ({ tools: [] }),
      getInitializationInfo: () => ({ serverCapabilities: { resources: {} } }),
      listResources: async () => ({ resources }),
      listResourceTemplates: async () => ({ resourceTemplates: [] }),
    } as never);
    const result = generate(manager, {
      serverIds: ["srv_docs"],
      serverNames: ["Harbor Docs"],
      convexAuthToken: "tok",
    });
    return { fetch, result };
  };

  it("sends the resources it lists, under the server's name", async () => {
    const resource = { uri: "harbor://policies/refunds", name: "refunds" };
    const { fetch, result } = run([resource]);
    await result;
    const { body } = fetch.mock.calls[0]![1] as { body: string };
    const { toolSnapshot } = JSON.parse(body);
    expect(toolSnapshot.servers).toMatchObject([
      { serverId: "Harbor Docs", resources: [resource] },
    ]);
    expect(toolSnapshot.builtInTools).toHaveLength(3);
  });

  it("is refused when it lists nothing", async () => {
    const { fetch, result } = run([]);
    await expect(result).rejects.toMatchObject({
      status: 400,
      message: "No tools found for selected servers",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
