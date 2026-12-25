import { describe, expect, it } from "vitest";
import { buildModelDefinition } from "../evals-runner.js";
import { decideTurnRail } from "../../utils/selection-rail.js";
import { getCanonicalModelId } from "../../../shared/types.js";

describe("inline eval billing", () => {
  it("keeps an admitted Codex case on its harness with an OpenAI key", () => {
    const definition = buildModelDefinition(
      { title: "Codex", model: "gpt-5", provider: "openai" },
      {
        inlineTests: true,
        suiteHostConfig: { harness: "codex" },
        modelApiKeys: { openai: "test-key" },
      },
    );
    expect(decideTurnRail({ model: definition })).toBe("hosted");
  });

  it.each([
    ["gpt-6.3-astra", "openai", "own-key"],
    ["gemini-helium", "google", "own-key"],
    ["openai/gpt-6.3-astra", "openai", "hosted"],
    ["gpt-6.3-astra", "google", "hosted"],
  ])("routes %s with a %s key to %s", (model, keyProvider, expected) => {
    const provider = model === "gemini-helium" ? "google" : "openai";
    const definition = buildModelDefinition(
      { title: model, model, provider },
      { inlineTests: true, modelApiKeys: { [keyProvider]: "test-key" } },
    );
    const id = getCanonicalModelId(String(definition.id), provider);
    expect(decideTurnRail({ model: { ...definition, id } })).toBe(expected);
  });
});

describe("eval model context windows", () => {
  it("uses catalog windows only for a provider-qualified matching model", () => {
    expect(
      buildModelDefinition({
        title: "GPT-5 Mini",
        model: "openai/gpt-5-mini",
        provider: "openai",
      }).contextLength,
    ).toBe(200000);
    expect(
      buildModelDefinition({
        title: "Grok 4.5",
        model: "spacexai/grok-4.5",
        provider: "xai",
      }).contextLength,
    ).toBe(500000);
  });

  it.each(["ollama", "openrouter"])(
    "does not borrow OpenAI's window for bare GPT-5 Mini under %s",
    (provider) => {
      expect(
        buildModelDefinition({
          title: "GPT-5 Mini",
          model: "gpt-5-mini",
          provider,
        }),
      ).not.toHaveProperty("contextLength");
    },
  );

  it("keeps custom unknown-model BYOK resolution without a static window", () => {
    expect(
      buildModelDefinition({
        title: "Custom model",
        model: "custom:Acme",
        provider: "custom",
      }),
    ).toEqual({
      id: "custom:Acme",
      name: "Custom model",
      provider: "custom",
      customProviderName: "Acme",
    });
  });
});
