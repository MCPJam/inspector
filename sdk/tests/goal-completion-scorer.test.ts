import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  model: vi.fn(() => ({})),
}));
vi.mock("ai", () => ({ generateObject: mocks.generate }));
vi.mock("../src/model-factory.js", () => ({
  createModelFromString: mocks.model,
}));
import { goalCompletionScorer } from "../src/scorers/goal-completion-scorer.js";
import type { ScorerContextV1 } from "../src/contract/types.js";
import { McpjamModelLeaseScope } from "../src/mcpjam-model-lease.js";

const context: ScorerContextV1 = {
  version: 1,
  scenario: { title: "Create ticket", scenarioKey: "ticket" },
  transcript: { toolCalls: [] },
  trace: {
    messages: [
      { role: "user", content: "Create a ticket" },
      { role: "tool", content: "x".repeat(20000) + "TAIL" },
    ],
  },
};
const options = {
  mode: "goalCompletion" as const,
  id: "goal",
  model: "openai/gpt-5.4-mini",
  apiKey: "test",
  modelLimits: {
    contextWindowTokens: 100000,
    outputTokens: 1000,
    supportedModalities: [],
  },
};
beforeEach(() => {
  mocks.model.mockClear();
  mocks.generate.mockReset();
  mocks.generate.mockResolvedValue({
    object: { score: 1, reason: "Done", rubricHits: [] },
  });
});

describe("local built-in goal completion", () => {
  it.each([
    { model: "openai/gpt-5.5" },
    {
      model: "openai/gpt-5.5",
      baseUrls: { openai: "https://provider.example/v1" },
    },
    {
      model: "custom/vision",
      customProviders: {
        custom: {
          name: "custom",
          protocol: "openai-compatible" as const,
          baseUrl: "https://provider.example/v1",
          modelIds: ["vision"],
        },
      },
    },
  ])("grades three images without explicit token counts: %o", async (route) => {
    const scorer = goalCompletionScorer({
      ...options,
      ...route,
      modelLimits: { ...options.modelLimits, supportedModalities: ["image"] },
    });
    const content = ["AQID", "BAUG", "BwgJ"].map((data) => ({
      type: "image" as const,
      image: "data:image/png;base64," + data,
    }));
    const result = await scorer.score({
      ...context,
      trace: { messages: [{ role: "user", content }] },
    });
    expect(result.kind).toBe("scored");
    expect(mocks.generate.mock.calls[0][0].messages[0].content).toEqual(
      expect.arrayContaining(
        content.map((part) => expect.objectContaining(part))
      )
    );
  });

  it("forwards renewable credentials and the caller's project and lease owner without changing identity", async () => {
    let token = "first";
    const auth = { getAuth: async () => token };
    const scope = new McpjamModelLeaseScope({ auth });
    const base = { ...options, model: "mcpjam/openai/gpt-5.4", apiKey: "" };
    const original = goalCompletionScorer(base);
    const scorer = goalCompletionScorer({
      ...base,
      mcpjamAuth: auth,
      mcpjamProject: "project-123",
      mcpjamLeaseScope: scope,
      baseUrls: { mcpjam: "https://staging.mcpjam.com" },
    });
    expect(scorer.definition).toEqual(original.definition);
    const forwarded = mocks.model.mock.lastCall;
    expect(forwarded).toEqual([
      base.model,
      expect.objectContaining({
        apiKey: "",
        mcpjamAuth: auth,
        mcpjamProject: "project-123",
        mcpjamLeaseScope: scope,
        baseUrls: { mcpjam: "https://staging.mcpjam.com" },
      }),
    ]);
    token = "rotated";
    expect(await auth.getAuth()).toBe("rotated");
    const release = vi.spyOn(scope, "release");
    await scorer.score(context);
    expect(release).not.toHaveBeenCalled();
    await scope.release();
  });

  it("keeps provider credentials and custom endpoints unchanged", async () => {
    const baseUrls = { openai: "https://provider.example/v1" };
    await goalCompletionScorer({ ...options, baseUrls }).score(context);
    expect(mocks.model).toHaveBeenCalledWith(options.model, {
      apiKey: options.apiKey,
      baseUrls,
      customProviders: undefined,
      mcpjamAuth: undefined,
      mcpjamProject: undefined,
      mcpjamLeaseScope: undefined,
    });
  });

  it("uses the complete evidence and caps instructions-only scores", async () => {
    const scorer = goalCompletionScorer({
      ...options,
      rubric: { instructions: "Verify the ticket exists" },
      evidence: (ctx) => ({
        version: 1,
        trace: ctx.trace,
        toolDefinitions: [{ name: "uncalled" }],
      }),
    });
    const result = await scorer.score(context);
    expect(result).toMatchObject({ kind: "scored", value: 0.85 });
    const request = mocks.generate.mock.calls[0][0];
    expect(request.messages[0].content[0].text).toContain("TAIL");
    expect(request.messages[0].content[0].text).toContain("uncalled");
  });
  it("refuses overflow before spending on a model call", async () => {
    const scorer = goalCompletionScorer({
      ...options,
      modelLimits: { ...options.modelLimits, contextWindowTokens: 1000 },
    });
    await expect(scorer.score(context)).rejects.toMatchObject({
      code: "judge_context_limit",
    });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([
    "anthropic/claude-haiku-5.5",
    "anthropic/claude-haiku-5-5",
    "mcpjam/anthropic/claude-haiku-5.5",
    "openrouter/anthropic/claude-haiku-5.5",
  ])(
    "grades screenshots with %s without sending temperature",
    async (model) => {
      const scorer = goalCompletionScorer({
        ...options,
        model,
        modelLimits: {
          contextWindowTokens: 1_000_000,
          outputTokens: 1000,
          supportedModalities: ["image"],
        },
        evidence: (ctx) => ({
          version: 1,
          trace: ctx.trace,
          artifacts: [
            {
              sourceId: "screenshot",
              modality: "image",
              mediaType: "image/png",
              data: "aGVsbG8=",
            },
          ],
        }),
      });
      await expect(scorer.score(context)).resolves.toMatchObject({
        kind: "scored",
      });
      const request = mocks.generate.mock.lastCall?.[0];
      expect(request).not.toHaveProperty("temperature");
      expect(request.messages[0].content).toContainEqual({
        type: "image",
        image: "data:image/png;base64,aGVsbG8=",
        mediaType: "image/png",
      });
    }
  );
});

it("uses automatically captured tool catalogs without an evidence callback", async () => {
  const result = await goalCompletionScorer(options).score({
    ...context,
    toolDefinitions: [
      {
        name: "never_called",
        inputSchema: {
          type: "object",
          properties: { ticket: { type: "string" } },
        },
      },
    ],
    recordedContext: [{ systemPrompt: "system at execution" }],
  });
  expect(result.kind).toBe("scored");
  const prompt = mocks.generate.mock.calls[0][0].messages[0].content[0].text;
  expect(prompt).toContain("never_called");
  expect(prompt).toContain("system at execution");
});

it("sends captured images as model parts and preserves provenance through the public evaluator result", async () => {
  const { resolveScoreDefinition, finalizeScoreResult } =
    await import("../src/contract/derive.js");
  const { toEvaluatorResult, fromEvaluatorResult } =
    await import("@mcpjam/evaluators/internal/contract/evaluator-derive");
  const scorer = goalCompletionScorer({
    ...options,
    modelLimits: {
      ...options.modelLimits,
      supportedModalities: ["image"],
      artifactInputTokens: 2048,
    },
  });
  const raw = await scorer.score({
    ...context,
    gradingKey: "ticket#3",
    trace: {
      messages: [
        {
          role: "user",
          content: [{ type: "image", image: "data:image/png;base64,AQID" }],
        },
      ],
    },
  });
  const parts = mocks.generate.mock.calls[0][0].messages[0].content;
  expect(parts).toContainEqual({
    type: "image",
    image: "data:image/png;base64,AQID",
    mediaType: "image/png",
  });
  const finalized = finalizeScoreResult(
    resolveScoreDefinition(scorer.definition),
    raw
  );
  expect(fromEvaluatorResult(toEvaluatorResult(finalized))).toEqual(finalized);
  expect(finalized).toMatchObject({
    judgeTemplateVersion: 15,
    evidenceHash: expect.any(String),
    evidenceManifest: {
      artifactSources: [
        {
          modality: "image",
          mediaType: "image/png",
          sourceId: expect.any(String),
        },
      ],
    },
  });
});

it("hashes the fitted evidence actually delivered to the provider", async () => {
  const { sha256Hex } = await import("../src/contract/canonical.js");
  const scorer = goalCompletionScorer({
    ...options,
    modelLimits: { ...options.modelLimits, maxRequestBytes: 6500 },
    evidence: () => ({
      version: 1,
      trace: {
        widgetSnapshots: [{ widgetHtml: "界".repeat(20000) }],
        messages: [
          {
            role: "tool",
            content: [{ type: "tool-result", output: "word ".repeat(4000) }],
          },
        ],
      },
    }),
  });
  const result = await scorer.score(context);
  const prompt = mocks.generate.mock.calls[0][0].messages[0].content[0].text;
  const sent = JSON.parse(
    prompt.split("<JUDGE_EVIDENCE>")[1].split("</JUDGE_EVIDENCE>")[0]
  );
  expect(prompt).not.toContain("界");
  expect(prompt).toContain("bytes removed");
  expect(result).toMatchObject({
    evidenceHash: sha256Hex(
      JSON.stringify({
        version: sent.version,
        trace: sent.trace,
        artifacts: [],
        changes: sent.changes,
      })
    ),
    evidenceManifest: {
      toolResultCount: 1,
      changes: [
        { reason: "widget_html", originalBytes: 60000 },
        { reason: "context_limit" },
      ],
    },
  });
});

it("does not charge the original attachment budget after withholding every image", async () => {
  const scorer = goalCompletionScorer({
    ...options,
    modelLimits: { ...options.modelLimits, artifactInputTokens: 100000 },
  });
  const result = await scorer.score({
    ...context,
    trace: {
      messages: [
        {
          role: "user",
          content: [{ type: "image", image: "data:image/png;base64,AQID" }],
        },
      ],
    },
  });
  expect(result.kind).toBe("scored");
  expect(mocks.generate.mock.calls[0][0].messages[0].content).toHaveLength(1);
});
