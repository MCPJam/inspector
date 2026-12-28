import { describe, expect, it } from "vitest";
import {
  swarmTargetBackendSelection,
  swarmTargetReasoningEffort,
  swarmTargetModelDefinition,
  swarmTargetSettings,
} from "../swarm-runner";

const none = { provider: "none", model: "none" } as const;

describe("swarmTargetModelDefinition", () => {
  it("legacy snapshot (no selection) keeps the pinned hosted flag and id lookup", async () => {
    const definition = await swarmTargetModelDefinition({
      modelId: "anthropic/claude-haiku-4.5",
    });
    expect(definition.id).toBe("anthropic/claude-haiku-4.5");
    expect(definition.hosted).toBeUndefined();
  });

  it("an explicit org selection is never hosted, even for a hosted catalog id", async () => {
    const definition = await swarmTargetModelDefinition({
      modelId: "anthropic/claude-haiku-4.5",
      hosted: true,
      resolvedSelection: {
        modelId: "anthropic/claude-haiku-4.5",
        source: "org",
        connectionRef: { kind: "orgProvider", id: "orgprov_1" },
        fallback: none,
      },
    });
    expect(definition.hosted).toBe(false);
  });

  it("a STORED legacy selection is never hosted (own key only), even with a hosted snapshot flag", async () => {
    const definition = await swarmTargetModelDefinition({
      modelId: "anthropic/claude-haiku-4.5",
      hosted: true,
      resolvedSelection: {
        source: "legacy",
        modelId: "anthropic/claude-haiku-4.5",
      },
    });
    expect(definition.id).toBe("anthropic/claude-haiku-4.5");
    expect(definition.hosted).toBe(false);
    // ...and it is never forwarded to the backend.
    expect(
      swarmTargetBackendSelection({
        modelId: "anthropic/claude-haiku-4.5",
        resolvedSelection: {
          source: "legacy",
          modelId: "anthropic/claude-haiku-4.5",
        },
      }),
    ).toBeUndefined();
  });

  it("a legacy selection for another model leaves the pinned routing alone", async () => {
    expect(
      (
        await swarmTargetModelDefinition({
          modelId: "anthropic/claude-haiku-4.5",
          hosted: true,
          resolvedSelection: { source: "legacy", modelId: "llama3" },
        })
      ).hosted,
    ).toBe(true);
  });

  it("a hosted selection is marked hosted", async () => {
    expect(
      (
        await swarmTargetModelDefinition({
          modelId: "anthropic/claude-haiku-4.5",
          resolvedSelection: {
            modelId: "anthropic/claude-haiku-4.5",
            source: "hosted",
            fallback: none,
          },
        })
      ).hosted,
    ).toBe(true);
  });

  it("a local selection runs its native id on its own provider", async () => {
    expect(
      await swarmTargetModelDefinition({
        modelId: "openai/gpt-4o",
        resolvedSelection: {
          modelId: "openai/gpt-4o",
          source: "local",
          connectionRef: { kind: "localProvider", providerKey: "openai" },
          nativeModelId: "gpt-4o",
          fallback: none,
        },
      }),
    ).toMatchObject({ id: "gpt-4o", provider: "openai", hosted: false });
  });

  it("a selection that disagrees with the pinned id, or is invalid, reads as legacy", async () => {
    expect(
      (
        await swarmTargetModelDefinition({
          modelId: "anthropic/claude-haiku-4.5",
          hosted: true,
          resolvedSelection: {
            modelId: "openai/gpt-4o",
            source: "org",
            connectionRef: { kind: "orgProvider", id: "orgprov_1" },
            fallback: none,
          },
        })
      ).hosted,
    ).toBe(true);
    expect(
      (
        await swarmTargetModelDefinition({
          modelId: "anthropic/claude-haiku-4.5",
          hosted: true,
          resolvedSelection: {
            modelId: "anthropic/claude-haiku-4.5",
            apiKey: "x",
          },
        })
      ).hosted,
    ).toBe(true);
  });
});

describe("swarmTargetBackendSelection", () => {
  const MODEL = "anthropic/claude-haiku-4.5";

  it("legacy snapshot: nothing to forward", () => {
    expect(swarmTargetBackendSelection({ modelId: MODEL })).toBeUndefined();
  });

  it("forwards a hosted selection with its fallback", () => {
    const selection = {
      modelId: MODEL,
      source: "hosted" as const,
      fallback: { provider: "openrouter" as const, model: "none" as const },
    };
    expect(
      swarmTargetBackendSelection({
        modelId: MODEL,
        resolvedSelection: selection,
      }),
    ).toEqual(selection);
  });

  it("forwards an org selection with its connectionRef", () => {
    const selection = {
      modelId: MODEL,
      source: "org" as const,
      connectionRef: { kind: "orgProvider" as const, id: "orgprov_1" },
      fallback: none,
    };
    expect(
      swarmTargetBackendSelection({
        modelId: MODEL,
        resolvedSelection: selection,
      }),
    ).toEqual(selection);
  });

  it("never forwards a local selection", () => {
    expect(
      swarmTargetBackendSelection({
        modelId: "openai/gpt-4o",
        resolvedSelection: {
          modelId: "openai/gpt-4o",
          source: "local",
          connectionRef: { kind: "localProvider", providerKey: "openai" },
          fallback: none,
        },
      }),
    ).toBeUndefined();
  });

  it("does not forward a selection for a different model than the pinned one", () => {
    expect(
      swarmTargetBackendSelection({
        modelId: MODEL,
        resolvedSelection: {
          modelId: "anthropic/claude-sonnet-4.5",
          source: "hosted",
          fallback: none,
        },
      }),
    ).toBeUndefined();
  });
});

describe("swarmTargetSettings", () => {
  const hosted = (settings?: Record<string, unknown>) => ({
    modelId: "anthropic/claude-haiku-4.5",
    temperature: 0.7,
    resolvedSelection: {
      modelId: "anthropic/claude-haiku-4.5",
      source: "hosted",
      ...(settings ? { settings } : {}),
      fallback: none,
    },
  });
  const definitionOf = (target: Parameters<typeof swarmTargetSettings>[0]) =>
    swarmTargetModelDefinition({ ...target, hosted: undefined });

  it("legacy snapshot: the host's temperature, as before", async () => {
    const target = { modelId: "anthropic/claude-haiku-4.5", temperature: 0.7 };
    expect(swarmTargetSettings(target, await definitionOf(target))).toEqual({
      temperature: 0.7,
    });
  });

  it("the saved temperature wins over the host default (no conflicting top-level value)", async () => {
    const target = hosted({ temperature: 0.2 });
    expect(swarmTargetSettings(target, await definitionOf(target))).toEqual({
      temperature: 0.2,
    });
  });

  it("a saved effort is carried to the rail; the host default temperature yields", async () => {
    const target = hosted({ reasoningEffort: "high" });
    expect(swarmTargetSettings(target, await definitionOf(target))).toEqual({
      reasoningEffort: "high",
    });
  });

  it("a saved temperature AND effort cannot both be honoured: refused", async () => {
    const target = hosted({ reasoningEffort: "high", temperature: 0.2 });
    const definition = await definitionOf(target);
    expect(() => swarmTargetSettings(target, definition)).toThrow(
      /capability_missing/,
    );
  });
});

describe("swarmTargetReasoningEffort", () => {
  const MODEL = "anthropic/claude-haiku-4.5";
  const none = { provider: "none" as const, model: "none" as const };

  it("reads the effort off a saved selection that names the pinned model", () => {
    expect(
      swarmTargetReasoningEffort({
        modelId: MODEL,
        resolvedSelection: {
          modelId: MODEL,
          source: "hosted",
          settings: { reasoningEffort: "high" },
          fallback: none,
        },
      }),
    ).toBe("high");
  });

  it("reads a LOCAL selection's effort too, though it is never forwarded", () => {
    expect(
      swarmTargetReasoningEffort({
        modelId: MODEL,
        resolvedSelection: {
          modelId: MODEL,
          source: "local",
          connectionRef: { kind: "localProvider", providerKey: "anthropic" },
          settings: { reasoningEffort: "low" },
          fallback: none,
        },
      }),
    ).toBe("low");
  });

  it("is absent for a legacy snapshot or a selection for another model", () => {
    expect(swarmTargetReasoningEffort({ modelId: MODEL })).toBeUndefined();
    expect(
      swarmTargetReasoningEffort({
        modelId: MODEL,
        resolvedSelection: {
          modelId: "openai/gpt-5",
          source: "hosted",
          settings: { reasoningEffort: "high" },
          fallback: none,
        },
      }),
    ).toBeUndefined();
  });
});

it("keeps the canonical provider when an org selection has a native model id", async () => {
  const definition = await swarmTargetModelDefinition({
    modelId: "anthropic/claude-haiku-4.5",
    resolvedSelection: {
      modelId: "anthropic/claude-haiku-4.5",
      nativeModelId: "claude-haiku-4-5-20251001",
      source: "org",
      connectionRef: { kind: "orgProvider", id: "orgprov_native" },
      fallback: none,
    },
  });
  expect(definition.provider).toBe("anthropic");
  expect(definition.id).toBe("claude-haiku-4-5-20251001");
  expect(definition.hosted).toBe(false);
});
