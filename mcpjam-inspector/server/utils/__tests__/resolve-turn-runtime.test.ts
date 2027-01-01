/**
 * `resolveTurnRuntime` — the shared runtime adapter. These tests lock the
 * byte-parity contract the synthetic (and future swarm) paths depend on:
 * the three-way MCPJam / cloud-BYOK / local-BYOK runtime shape, the exact
 * hosted endpoint + extra body fields, the local model build, the approval
 * guard, and the `/stream/org/local-usage` writeback body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelDefinition } from "@/shared/types";

const resolveSyntheticModelSourceMock = vi.fn();
const assertOrgModelAllowedMock = vi.fn();
const buildOrgModelFromResolvedConfigMock = vi.fn();

vi.mock("../org-model-config.js", async () => {
  const actual = await vi.importActual<typeof import("../org-model-config.js")>(
    "../org-model-config.js",
  );
  return {
    ...actual,
    resolveSyntheticModelSource: (...args: unknown[]) =>
      resolveSyntheticModelSourceMock(...args),
  };
});

vi.mock("@mcpjam/sdk/model-factory", async () => {
  const actual = await vi.importActual<
    typeof import("@mcpjam/sdk/model-factory")
  >("@mcpjam/sdk/model-factory");
  return {
    ...actual,
    assertOrgModelAllowed: (...args: unknown[]) =>
      assertOrgModelAllowedMock(...args),
    buildOrgModelFromResolvedConfig: (...args: unknown[]) =>
      buildOrgModelFromResolvedConfigMock(...args),
  };
});

import {
  resolveTurnRuntime,
  classifyTurnFailure,
} from "../resolve-turn-runtime.js";
import { McpAdmissionError } from "../mcp-backpressure.js";
import { getEffectiveSkillToolsAndPrompt } from "../computers/effective-skill-tools.js";
import type { UnifiedTurnResult } from "../turn-execution.js";

const MCPJAM_MODEL: ModelDefinition = {
  id: "anthropic/claude-haiku-4.5",
  name: "Claude Haiku",
  provider: "anthropic",
};
const BYOK_MODEL: ModelDefinition = {
  id: "claude-3-5-sonnet-latest",
  name: "Claude",
  provider: "anthropic",
};
const LOCAL_MODEL: ModelDefinition = {
  id: "llama3",
  name: "Llama3 local",
  provider: "ollama",
};
/** The Cursor CLI host template's neutral sentinel — no provider serves it. */
const CURSOR_SENTINEL_MODEL: ModelDefinition = {
  id: "cursor/auto",
  name: "Cursor Auto",
  provider: "cursor",
};

const baseArgs = (overrides: Record<string, unknown> = {}) => ({
  modelDefinition: MCPJAM_MODEL,
  projectId: "proj-1",
  authHeader: "Bearer abc",
  scenarioId: "scenario-1",
  accessVersion: 3,
  serverIds: ["server-a"],
  sourceType: "scenario" as const,
  chatSessionId: "sess_1",
  attribution: { journeyRunId: "run-xyz" },
  ...overrides,
});

/** A successful direct-turn result the way `runUnifiedAssistantTurn` returns it. */
const successResult = (): UnifiedTurnResult =>
  ({
    messages: [],
    newMessages: [],
    assistantMessages: [],
    toolCalls: [],
    toolResults: [],
    usage: { totalTokens: 11 },
    finishReason: "stop",
    turnTrace: {
      turnId: "turn-1",
      promptIndex: 2,
      startedAt: 0,
      endedAt: 1,
      spans: [],
      usage: { totalTokens: 11 },
      finishReason: "stop",
    },
    aborted: false,
  }) as unknown as UnifiedTurnResult;

const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
  globalThis.fetch = fetchMock as never;
  resolveSyntheticModelSourceMock.mockReset();
  assertOrgModelAllowedMock.mockReset();
  buildOrgModelFromResolvedConfigMock.mockReset();
  buildOrgModelFromResolvedConfigMock.mockReturnValue({ localModel: true });
  fetchMock.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = originalFetch;
  vi.clearAllMocks();
});

describe("resolveTurnRuntime — runtime shape", () => {
  it("carries the public Codex gateway's saved selection through to the harness", async () => {
    const modelId = "custom:qa-gateway/gpt-5-nano";
    const selection = {
      source: "org" as const,
      modelId,
      connectionRef: { kind: "orgProvider" as const, id: "qa-connection" },
      fallback: { provider: "none" as const, model: "none" as const },
    };
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "custom:qa-gateway" },
    });
    const result = await resolveTurnRuntime(baseArgs({
      sourceType: "direct",
      harness: "codex",
      modelDefinition: {
        id: modelId,
        name: "GPT",
        provider: "custom",
        customProviderName: "qa-gateway",
      },
      modelSelection: selection,
    }));

    expect(resolveSyntheticModelSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ harness: "codex", modelSelection: selection }),
    );
    expect(result.runtime).toMatchObject({
      kind: "hosted",
      harness: "codex",
      modelSelection: selection,
    });
  });

  it("MCPJam → hosted /stream, no providerKey, no-op usage writeback", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const rt = await resolveTurnRuntime(baseArgs());

    expect(rt.modelSource).toBe("mcpjam");
    expect(rt.runtime).toEqual({ kind: "hosted", endpointPath: "/stream" });
    // Hosted writeback is a no-op (backend records usage server-side).
    await rt.finalizeUsage(successResult());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("MCPJam forwards caller extraBodyFields + harness when present", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const rt = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: MCPJAM_MODEL,
        extraBodyFields: { foo: "bar" },
        harness: "claude-code",
      }),
    );

    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream",
      extraBodyFields: { foo: "bar" },
      harness: "claude-code",
    });
  });

  it("MCPJam sends a per-step output ceiling in the hosted body", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const rt = await resolveTurnRuntime(
      baseArgs({ extraBodyFields: { foo: "bar" }, maxOutputTokens: 16_384 }),
    );

    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream",
      extraBodyFields: { foo: "bar", maxOutputTokens: 16_384 },
    });
  });

  it("a harness host is never given an output ceiling, whatever the caller asks", async () => {
    // The harness model broker clamps `max_tokens` to a ceiling without
    // touching the model's thinking budget, so one below the broker's own
    // default can make every thinking turn fail. Today `runHarnessTurn` reads
    // only `extraBodyFields.modelSelection`, which is what keeps the field
    // harmless; the guarantee is held here, where the body is built, so it does
    // not depend on what that reader forwards tomorrow.
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });

    const rt = await resolveTurnRuntime(
      baseArgs({ harness: "claude-code", maxOutputTokens: 16_384 }),
    );

    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream",
      harness: "claude-code",
    });
    const withFields = await resolveTurnRuntime(
      baseArgs({
        harness: "claude-code",
        extraBodyFields: { foo: "bar" },
        maxOutputTokens: 16_384,
      }),
    );
    expect(
      (withFields.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).toEqual({ foo: "bar" });
  });

  it("cloud BYOK never receives the output ceiling", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    const rt = await resolveTurnRuntime(
      baseArgs({ modelDefinition: BYOK_MODEL, maxOutputTokens: 16_384 }),
    );

    expect(
      (rt.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).not.toHaveProperty("maxOutputTokens");
  });

  it.each(["swarm", "eval", "direct"] as const)(
    "a Cursor client on a %s run is a harness turn on the organization's key",
    async (sourceType) => {
      // The sentinel names no provider model, so nothing is resolved against
      // an org provider; the turn's own check of the org key runs in
      // `runHarnessTurn`, before any box is reserved.
      resolveSyntheticModelSourceMock.mockResolvedValue({
        source: "external-account",
      });

      const rt = await resolveTurnRuntime(
        baseArgs({
          modelDefinition: CURSOR_SENTINEL_MODEL,
          harness: "cursor",
          sourceType,
        }),
      );

      expect(rt.modelSource).toBe("external-account");
      expect(rt.runtime).toEqual({
        kind: "hosted",
        endpointPath: "/stream",
        harness: "cursor",
      });
      await rt.finalizeUsage(successResult());
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("a Cursor client is refused in User Testing session simulation, whatever the model, before anything resolves", async () => {
    for (const modelDefinition of [CURSOR_SENTINEL_MODEL, MCPJAM_MODEL]) {
      await expect(
        resolveTurnRuntime(
          baseArgs({ modelDefinition, harness: "cursor", sourceType: "scenario" }),
        ),
      ).rejects.toThrow(
        "Cursor CLI runs only in the Playground, evals, swarms and the API. " +
          "Choose a different client for this study.",
      );
    }
    expect(resolveSyntheticModelSourceMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["direct", "event", "swarm"] as const)(
    "the sentinel without its harness is refused on %s, not routed to a provider",
    async (sourceType) => {
      // The v1 agent and MCP Events never select a harness, and a brokered
      // harness can't run a model the vendor's account chooses. Refused before
      // the caller marks the turn as possibly-spent, where a provider lookup
      // would answer `provider_not_configured: cursor`.
      resolveSyntheticModelSourceMock.mockResolvedValue({
        source: "external-account",
      });
      for (const harness of [undefined, "claude-code" as const]) {
        await expect(
          resolveTurnRuntime(
            baseArgs({
              modelDefinition: CURSOR_SENTINEL_MODEL,
              sourceType,
              ...(harness ? { harness } : {}),
            }),
          ),
        ).rejects.toThrow(/cursor\/auto[\s\S]*not a model MCPJam can run/);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("cloud BYOK → hosted /stream/org with providerKey + serverIds (byte-parity body)", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });

    const rt = await resolveTurnRuntime(
      baseArgs({ modelDefinition: BYOK_MODEL, extraBodyFields: { keep: 1 } }),
    );

    expect(rt.modelSource).toBe("byok");
    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream/org",
      // Caller fields first, then the sibling contract fields.
      extraBodyFields: {
        keep: 1,
        providerKey: "anthropic",
        serverIds: ["server-a"],
      },
    });
    // Hosted → no local-usage writeback.
    await rt.finalizeUsage(successResult());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cloud BYOK omits serverIds when none are selected", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "openai" },
    });

    const rt = await resolveTurnRuntime(
      baseArgs({ modelDefinition: BYOK_MODEL, serverIds: [] }),
    );

    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream/org",
      extraBodyFields: { providerKey: "openai" },
    });
  });

  it("local BYOK → direct runtime with the model built and no provider metadata", async () => {
    const provider = { providerKey: "openai" } as never;
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: { runtimeLocation: "local", provider },
    });

    const rt = await resolveTurnRuntime(
      baseArgs({ modelDefinition: LOCAL_MODEL }),
    );

    expect(rt.modelSource).toBe("local_byok");
    expect(assertOrgModelAllowedMock).toHaveBeenCalledWith(provider, "llama3");
    // With the hosted egress guard as its fetch (plain fetch locally).
    expect(buildOrgModelFromResolvedConfigMock).toHaveBeenCalledWith(
      provider,
      "llama3",
      { fetch: expect.any(Function) },
    );
    expect(rt.runtime).toEqual({
      kind: "direct",
      // The built model, wrapped so each provider attempt asks the backend
      // first (`local-org-attempt-admission.ts`).
      llmModel: expect.objectContaining({
        specificationVersion: "v4",
        doStream: expect.any(Function),
      }),
      modelId: "llama3",
      toolNameProvider: "openai",
    });
    // Byte-parity: no provider string is forwarded (spans carried none before).
    expect((rt.runtime as { provider?: string }).provider).toBeUndefined();
  });

  it("local BYOK on a HARNESS host is refused, never run on the direct engine", async () => {
    // The direct runtime has no `harness` field: returning it would run the
    // emulated engine on the org's local key under the harness's name.
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as never,
      },
    });

    await expect(
      resolveTurnRuntime(
        baseArgs({ modelDefinition: LOCAL_MODEL, harness: "claude-code" }),
      ),
    ).rejects.toThrow(
      "The Claude Code client needs a supported model and an eligible Anthropic connection. Choose another model or contact your organization admin.",
    );
    expect(buildOrgModelFromResolvedConfigMock).not.toHaveBeenCalled();
  });

  it("local BYOK + requireToolApproval=true with a tool that asks throws before building the model", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as never,
      },
    });

    await expect(
      resolveTurnRuntime(
        baseArgs({
          modelDefinition: LOCAL_MODEL,
          requireToolApproval: true,
          tools: {
            search: {
              description: "noop",
              needsApproval: true,
              execute: async () => ({}),
            },
            loadSkill: {
              description: "load",
              needsApproval: false,
              execute: async () => "",
            },
          } as never,
        }),
      ),
    ).rejects.toThrow(/approval-required tool calls.*Disable tool approval/i);

    expect(buildOrgModelFromResolvedConfigMock).not.toHaveBeenCalled();
  });

  it("local BYOK + requireToolApproval=true runs when only skill tools are advertised", async () => {
    // Skill tools never ask, so a scenario with approval on and nothing else
    // to call has no approval for this runtime to fail on.
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as never,
      },
    });
    const skills = getEffectiveSkillToolsAndPrompt({
      explicitServerIds: [],
      pluginServerIds: [],
      effectiveServerIds: [],
      servers: [],
      pluginSkills: [],
      standaloneSkills: [
        {
          ref: "pdf-processing",
          skillId: "sk_library",
          name: "pdf-processing",
          description: "Process PDFs",
          content: "BODY",
          aggregateHash: "agg",
          files: [],
          channels: [],
        },
      ],
      serverSkills: [],
      localSkills: [],
      pluginVersions: [],
      problems: [],
    });

    const rt = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: LOCAL_MODEL,
        requireToolApproval: true,
        tools: skills.tools,
      }),
    );

    expect(rt.runtime.kind).toBe("direct");
    expect(buildOrgModelFromResolvedConfigMock).toHaveBeenCalled();
  });
});

describe("resolveTurnRuntime: saved selection forwarding", () => {
  const none = { provider: "none", model: "none" } as const;
  const HOSTED_SELECTION = {
    modelId: "anthropic/claude-haiku-4.5",
    source: "hosted" as const,
    fallback: { provider: "openrouter" as const, model: "none" as const },
  };
  const ORG_SELECTION = {
    modelId: "anthropic/claude-3-5-sonnet-latest",
    source: "org" as const,
    connectionRef: { kind: "orgProvider" as const, id: "orgprov_1" },
    nativeModelId: "claude-3-5-sonnet-latest",
    fallback: none,
  };

  it("a hosted selection rides the /stream body with its fallback", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    const rt = await resolveTurnRuntime(
      baseArgs({ modelSelection: HOSTED_SELECTION }),
    );
    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream",
      extraBodyFields: { modelSelection: HOSTED_SELECTION },
    });
    // The WHOLE selection reaches the resolver: it decides the source (the
    // resolver forwards only an org one to `/stream/org/resolve`).
    expect(resolveSyntheticModelSourceMock.mock.calls[0][0]).toMatchObject({
      modelSelection: HOSTED_SELECTION,
    });
  });

  it("a stored legacy selection decides the rail but is never sent on any body", async () => {
    // The resolver (mocked here) puts a legacy selection on the own-key path;
    // `selection-rail.test.ts` pins that it never answers `mcpjam` for one.
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const legacy = { source: "legacy" as const, modelId: MCPJAM_MODEL.id };
    const rt = await resolveTurnRuntime(baseArgs({ modelSelection: legacy }));
    expect(resolveSyntheticModelSourceMock.mock.calls[0][0]).toMatchObject({
      modelSelection: legacy,
    });
    expect(rt.modelSource).toBe("byok");
    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream/org",
      extraBodyFields: { providerKey: "anthropic", serverIds: ["server-a"] },
    });
  });

  it("a local selection decides the rail but is never sent to the backend", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const local = {
      modelId: MCPJAM_MODEL.id,
      source: "local" as const,
      connectionRef: {
        kind: "localProvider" as const,
        providerKey: "anthropic",
      },
      fallback: none,
    };
    const rt = await resolveTurnRuntime(baseArgs({ modelSelection: local }));
    expect(resolveSyntheticModelSourceMock.mock.calls[0][0]).toMatchObject({
      modelSelection: local,
    });
    expect(
      (rt.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).not.toHaveProperty("modelSelection");
  });

  it("an org selection rides the /stream/org body and the org resolve", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const rt = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: BYOK_MODEL,
        modelSelection: ORG_SELECTION,
        extraBodyFields: { journeyRunId: "run-xyz" },
      }),
    );
    expect(rt.runtime).toEqual({
      kind: "hosted",
      endpointPath: "/stream/org",
      extraBodyFields: {
        journeyRunId: "run-xyz",
        providerKey: "anthropic",
        serverIds: ["server-a"],
        modelSelection: ORG_SELECTION,
      },
    });
    expect(resolveSyntheticModelSourceMock.mock.calls[0][0]).toMatchObject({
      modelSelection: ORG_SELECTION,
    });
  });

  it("a harness turn's runtime carries its org selection, typed", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const rt = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: BYOK_MODEL,
        modelSelection: ORG_SELECTION,
        harness: "claude-code",
      }),
    );
    expect(rt.runtime).toMatchObject({
      endpointPath: "/stream/org",
      harness: "claude-code",
      modelSelection: ORG_SELECTION,
    });
  });

  it("a selection is only sent on the rail it names", async () => {
    // A hosted selection that somehow resolves to an org rail (and the
    // reverse) is not sent: the backend would refuse it on that route.
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const org = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: BYOK_MODEL,
        modelSelection: HOSTED_SELECTION,
      }),
    );
    expect(
      (org.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).not.toHaveProperty("modelSelection");

    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    const hosted = await resolveTurnRuntime(
      baseArgs({ modelSelection: ORG_SELECTION }),
    );
    expect(hosted.runtime).toEqual({ kind: "hosted", endpointPath: "/stream" });
  });

  it("hosted: a per-run effort the selection lacks rides top-level instead of being refused", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    const override = await resolveTurnRuntime(
      baseArgs({
        modelSelection: HOSTED_SELECTION,
        settings: { reasoningEffort: "low" },
      }),
    );
    expect(override.runtime).toMatchObject({
      kind: "hosted",
      endpointPath: "/stream",
      extraBodyFields: {
        modelSelection: HOSTED_SELECTION,
        reasoningEffort: "low",
      },
    });
    // No selection at all: still forwarded (a chat turn's own effort).
    const bare = await resolveTurnRuntime(
      baseArgs({ settings: { reasoningEffort: "high" } }),
    );
    expect(bare.runtime).toMatchObject({
      extraBodyFields: { reasoningEffort: "high" },
    });
    // On the selection already: nothing extra.
    const saved = {
      ...HOSTED_SELECTION,
      settings: { reasoningEffort: "high" },
    };
    const same = await resolveTurnRuntime(
      baseArgs({
        modelSelection: saved as never,
        settings: { reasoningEffort: "high" },
      }),
    );
    expect(
      (same.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).not.toHaveProperty("reasoningEffort");
  });

  it("org cloud no longer refuses an effort: the selection carries it, a per-run one rides top-level", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    // On the selection already: nothing extra on the body.
    const saved = { ...ORG_SELECTION, settings: { reasoningEffort: "high" } };
    const same = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: BYOK_MODEL,
        modelSelection: saved as never,
        settings: { reasoningEffort: "high" },
      }),
    );
    const sameBody = (
      same.runtime as { extraBodyFields?: Record<string, unknown> }
    ).extraBodyFields;
    expect(sameBody).not.toHaveProperty("reasoningEffort");
    expect(sameBody).toHaveProperty("modelSelection", saved);
    // A per-run effort the selection lacks is forwarded, not refused.
    const override = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: BYOK_MODEL,
        modelSelection: ORG_SELECTION,
        settings: { reasoningEffort: "low" },
      }),
    );
    expect(
      (override.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).toHaveProperty("reasoningEffort", "low");
  });

  it("no selection leaves every body as it was", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "anthropic" },
    });
    const rt = await resolveTurnRuntime(
      baseArgs({ modelDefinition: BYOK_MODEL }),
    );
    expect(
      (rt.runtime as { extraBodyFields?: Record<string, unknown> })
        .extraBodyFields,
    ).not.toHaveProperty("modelSelection");
  });
});

describe("resolveTurnRuntime — local usage writeback (finalizeUsage)", () => {
  const localArgs = () =>
    baseArgs({
      modelDefinition: LOCAL_MODEL,
      // resolveSyntheticModelSource is mocked, so modelDefinition only feeds
      // the local model build (modelId "llama3").
    });

  beforeEach(() => {
    resolveSyntheticModelSourceMock.mockResolvedValue({
      source: "local_byok",
      orgRuntime: {
        runtimeLocation: "local",
        provider: { providerKey: "openai" } as never,
      },
    });
  });

  it("posts /stream/org/local-usage with the byte-identical body incl. journeyRunId", async () => {
    const rt = await resolveTurnRuntime(localArgs());

    await rt.finalizeUsage(successResult());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string; headers: Record<string, string> },
    ];
    expect(url).toBe("https://convex.test/stream/org/local-usage");
    expect(init.headers.Authorization).toBe("Bearer abc");
    expect(JSON.parse(init.body)).toEqual({
      projectId: "proj-1",
      providerKey: "openai",
      model: "llama3",
      usage: { totalTokens: 11 },
      finishReason: "stop",
      chatSessionId: "sess_1",
      sourceType: "scenario",
      turnId: "turn-1",
      promptIndex: 2,
      scenarioId: "scenario-1",
      accessVersion: 3,
      serverIds: ["server-a"],
      journeyRunId: "run-xyz",
    });
  });

  it("names the MCP Events trigger run on the body, so the backend charges its spend cap", async () => {
    const rt = await resolveTurnRuntime(
      baseArgs({
        modelDefinition: LOCAL_MODEL,
        sourceType: "event",
        attribution: { eventRunId: "event-run-1" },
      }),
    );

    await rt.finalizeUsage(successResult());

    const [, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string },
    ];
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      sourceType: "event",
      eventRunId: "event-run-1",
    });
    expect(body).not.toHaveProperty("journeyRunId");
  });

  it("puts each call's returned price on that call's llm span of the turn", async () => {
    const cost = (amountUsd: number) => ({
      calculationVersion: 1,
      currency: "USD",
      completeness: "complete",
      amountUsd,
      source: "customer_rate",
      funding: "customer",
    });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        costs: { "turn-1:0": cost(0.01), "turn-1:1": cost(0.5) },
      }),
    );
    const span = (id: string, category: "step" | "llm", stepIndex: number) => ({
      id,
      name: id,
      category,
      stepIndex,
      startMs: 0,
      endMs: 1,
    });
    const result = successResult();
    result.turnTrace!.spans = [
      span("step-0", "step", 0),
      span("llm-0", "llm", 0),
      span("llm-1", "llm", 1),
    ];
    result.modelCalls = [0, 1].map((stepIndex) => ({
      callId: `turn-1:${stepIndex}`,
      stepIndex,
      usage: { totalTokens: 5 },
      finishedAt: 1,
    }));
    const rt = await resolveTurnRuntime(localArgs());

    await rt.finalizeUsage(result);

    expect(
      result.turnTrace!.spans.map((s) => [s.id, s.callId, s.cost?.amountUsd]),
    ).toEqual([
      ["step-0", undefined, undefined],
      ["llm-0", "turn-1:0", 0.01],
      ["llm-1", "turn-1:1", 0.5],
    ]);
  });

  it("does NOT fire on an aborted result", async () => {
    const rt = await resolveTurnRuntime(localArgs());

    const aborted = { ...successResult(), aborted: true } as UnifiedTurnResult;
    await rt.finalizeUsage(aborted);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("swallows a writeback rejection (best-effort parity with the old fire-and-forget catch)", async () => {
    // Parity with the OLD `buildLocalOrgOnPersist`, where the writeback was
    // `postLocalUsage({...}).catch((err) => logger.warn(...))`: a
    // `/stream/org/local-usage` outage NEVER failed the turn. The new
    // `finalizeUsage` awaits the post, so a rejection must be caught here or
    // it would fail an otherwise-successful synthetic turn.
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const rt = await resolveTurnRuntime(localArgs());

    await expect(rt.finalizeUsage(successResult())).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("classifyTurnFailure (exported single source of truth)", () => {
  it("folds rate-limit / spend / cap messages into rate_limited", () => {
    expect(classifyTurnFailure("Rate limit exceeded")).toBe("rate_limited");
    expect(classifyTurnFailure("ratelimit hit")).toBe("rate_limited");
    expect(classifyTurnFailure("daily spend cap reached")).toBe("rate_limited");
    expect(classifyTurnFailure("hard cap hit")).toBe("rate_limited");
  });

  it("folds org spend-cap phrasings (quota / budget) into rate_limited", () => {
    // An org spend-cap can surface as "quota"/"budget" wording; it must reach
    // rate_limited so the swarm fan-out's whole-run stop can fire.
    expect(classifyTurnFailure("Organization quota exceeded")).toBe(
      "rate_limited",
    );
    expect(classifyTurnFailure("monthly budget exhausted")).toBe(
      "rate_limited",
    );
  });

  it("folds a bare 429 / 'too many requests' into rate_limited", () => {
    // The local-BYOK path re-throws the provider's sentence with no code and
    // no HTTP status appended, so a throttled user key arrives as prose only.
    expect(classifyTurnFailure("429 Too Many Requests")).toBe("rate_limited");
    expect(classifyTurnFailure("Anthropic returned Too Many Requests")).toBe(
      "rate_limited",
    );
    // The wording a real throttle produces: the AI SDK retries three times and
    // wraps the last provider error in a `RetryError`.
    expect(
      classifyTurnFailure(
        "Failed after 3 attempts. Last error: Too Many Requests",
      ),
    ).toBe("rate_limited");
  });

  it("does NOT read a port or id that merely contains 429 as rate_limited", () => {
    expect(classifyTurnFailure("connect ECONNREFUSED 127.0.0.1:4291")).toBe(
      "failed",
    );
    expect(classifyTurnFailure("run 14290 aborted")).toBe("failed");
    // The exact port, not just a longer one: `:429` is the whole number.
    expect(classifyTurnFailure("connect ECONNREFUSED 127.0.0.1:429")).toBe(
      "failed",
    );
    expect(classifyTurnFailure("listen EADDRINUSE 0.0.0.0:429")).toBe("failed");
    expect(classifyTurnFailure("turn took 1.429 seconds")).toBe("failed");
  });

  it("does NOT read MCPJam's own MCP queue wait as a spend cap", () => {
    // The SDK flattens the queue's error into its connection error. Built from
    // the real error so a reworded message cannot bring the bug back.
    const queueWait = new McpAdmissionError("mcp_admission_wait_exhausted");
    expect(
      classifyTurnFailure(
        `Failed to connect to MCP server "srv_1" using Streamable HTTP, and this server's declared transport rules out the SSE fallback. Streamable HTTP error: Version negotiation probe failed: ${queueWait.message}`,
      ),
    ).toBe("failed");
  });

  it("does NOT over-match 'capacity'/'recap'/'escape' as rate_limited", () => {
    // `cap` is word-anchored — a provider capacity error is a hard failure.
    expect(classifyTurnFailure("model capacity exceeded")).toBe("failed");
    expect(classifyTurnFailure("rate capacity exceeded")).toBe("failed");
    expect(classifyTurnFailure("here is a recap of the run")).toBe("failed");
    expect(classifyTurnFailure("attempting to escape")).toBe("failed");
  });

  it("never reads an empty model response as a rate limit", () => {
    // Verbatim from a staging swarm: gemini-3.5-flash spent its output tokens
    // on hidden reasoning. "budget" in the explanation is tokens, not spend.
    expect(
      classifyTurnFailure(
        "Backend step returned no content (stream error or empty response) — the model emitted no text, no reasoning and no tool call (finishReason: length). The model reached its output-token limit (2871 output tokens) before producing anything visible, which usually means the budget went to reasoning the provider does not stream back. (provider_empty_response)",
      ),
    ).toBe("failed");
  });

  it("maps everything else to failed", () => {
    expect(classifyTurnFailure("provider exploded")).toBe("failed");
    expect(classifyTurnFailure("")).toBe("failed");
  });
});

describe("resolveTurnRuntime — classifyFailure", () => {
  it("folds rate-limit / spend / cap messages into rate_limited, else failed", async () => {
    resolveSyntheticModelSourceMock.mockResolvedValue({ source: "mcpjam" });
    const rt = await resolveTurnRuntime(baseArgs());

    expect(rt.classifyFailure("Rate limit exceeded")).toBe("rate_limited");
    expect(rt.classifyFailure("daily spend cap reached")).toBe("rate_limited");
    expect(rt.classifyFailure("hard cap hit")).toBe("rate_limited");
    expect(rt.classifyFailure("provider exploded")).toBe("failed");
  });
});
