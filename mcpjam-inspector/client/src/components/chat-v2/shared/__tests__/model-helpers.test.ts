import { describe, expect, it } from "vitest";
import type { ModelDefinition } from "@/shared/types";
import {
  buildAvailableModels,
  buildAvailableModelsFromOrgConfig,
  getDefaultModel,
  getProviderDisplayName,
  isMCPJamProvidedModelMenuItem,
  isOrgProviderAvailable,
  pickOwnProviderModel,
} from "../model-helpers";

// A hosted model the backend catalog knows about but the static SUPPORTED_MODELS
// list does NOT — the whole reason this PR exists.
const CATALOG_ONLY: ModelDefinition = {
  id: "newvendor/brand-new-model",
  name: "Brand New Model",
  provider: "newvendor",
  hosted: true,
  guestAllowed: false,
};

const NO_KEYS = {
  hasToken: () => false,
  getOpenRouterSelectedModels: () => [],
  isOllamaRunning: false,
  ollamaModels: [] as ModelDefinition[],
  getAzureBaseUrl: () => "",
  customProviders: [],
};

describe("org model helpers", () => {
  it("prefers Claude Haiku 4.5 as the MCPJam default model", () => {
    expect(
      getDefaultModel([
        {
          id: "anthropic/claude-haiku-4.5",
          name: "Claude Haiku 4.5",
          provider: "anthropic",
        },
        {
          id: "mistralai/mistral-small-2603",
          name: "Mistral Small 4",
          provider: "mistral",
        },
      ]).id,
    ).toBe("anthropic/claude-haiku-4.5");
  });

  it("includes enabled custom providers that do not require an API key", () => {
    const orgConfig = {
      providers: [
        {
          providerKey: "custom:local",
          enabled: true,
          baseUrl: "https://models.example/v1",
          modelIds: ["llama-3"],
          displayName: "Local",
          hasSecret: false,
        },
      ],
    };

    expect(isOrgProviderAvailable(orgConfig, "custom:local")).toBe(true);
    expect(buildAvailableModelsFromOrgConfig(orgConfig)).toContainEqual({
      id: "custom:local:llama-3",
      name: "Local / llama-3",
      provider: "custom",
      hosted: false,
      customProviderName: "local",
      orgProvider: { providerKey: "custom:local" },
      // An older backend sent no APIs: the gateway serves no harness.
      gateway: { providerKey: "custom:local", apis: [] },
    });
  });

  it("includes Amazon Bedrock selected models when configured with a secret", () => {
    const orgConfig = {
      providers: [
        {
          providerKey: "bedrock",
          enabled: true,
          baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
          selectedModels: [
            "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
            "us.amazon.nova-pro-v1:0",
          ],
          hasSecret: true,
        },
      ],
    };

    expect(isOrgProviderAvailable(orgConfig, "bedrock")).toBe(true);
    const models = buildAvailableModelsFromOrgConfig(orgConfig);
    expect(models).toContainEqual({
      id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      name: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      provider: "bedrock",
      hosted: false,
      orgProvider: { providerKey: "bedrock" },
    });
    expect(models).toContainEqual({
      id: "us.amazon.nova-pro-v1:0",
      name: "us.amazon.nova-pro-v1:0",
      provider: "bedrock",
      hosted: false,
      orgProvider: { providerKey: "bedrock" },
    });
  });

  it("omits Amazon Bedrock models when no secret is configured", () => {
    const orgConfig = {
      providers: [
        {
          providerKey: "bedrock",
          enabled: true,
          baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
          selectedModels: ["us.amazon.nova-pro-v1:0"],
          hasSecret: false,
        },
      ],
    };

    expect(isOrgProviderAvailable(orgConfig, "bedrock")).toBe(false);
    expect(
      buildAvailableModelsFromOrgConfig(orgConfig).some(
        (m) => m.provider === "bedrock"
      )
    ).toBe(false);
  });

  // Many bare BYOK ids (`claude-fable-5`, `gpt-5-nano`, …) canonicalize with
  // their provider to a hosted twin, and the server reads that pair as hosted
  // on purpose. The explicit `false` is the only way a request can say "this
  // row is the user's own key" — so every SUPPORTED_MODELS-derived row must
  // carry it.
  it("stamps local BYOK rows from SUPPORTED_MODELS with hosted: false", () => {
    const models = buildAvailableModels({
      ...NO_KEYS,
      hasToken: (provider) => provider === "anthropic",
      hostedCatalog: [CATALOG_ONLY],
    });
    const own = models.filter((m) => m.provider === "anthropic");
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((m) => m.hosted === false)).toBe(true);
    expect(own.map((m) => String(m.id))).toContain("claude-fable-5");
    // The hosted source is untouched.
    expect(models).toContainEqual(CATALOG_ONLY);
  });

  it("stamps org-key rows from SUPPORTED_MODELS with hosted: false", () => {
    const models = buildAvailableModelsFromOrgConfig(
      {
        providers: [{ providerKey: "anthropic", enabled: true, hasSecret: true }],
      },
      [CATALOG_ONLY]
    );
    const fable = models.find((m) => String(m.id) === "claude-fable-5");
    expect(fable).toMatchObject({ provider: "anthropic", hosted: false });
    expect(
      models
        .filter((m) => m.provider === "anthropic")
        .every((m) => m.hosted === false)
    ).toBe(true);
  });

  it("isMCPJamProvidedModelMenuItem treats an explicit hosted: false as own-provider", () => {
    expect(
      isMCPJamProvidedModelMenuItem({
        id: "claude-fable-5",
        name: "Claude Fable 5",
        provider: "anthropic",
        hosted: false,
      })
    ).toBe(false);
    // The stamp wins even over a prefixed id the static check would call hosted.
    expect(
      isMCPJamProvidedModelMenuItem({
        id: "anthropic/claude-fable-5",
        name: "Claude Fable 5",
        provider: "anthropic",
        hosted: false,
      })
    ).toBe(false);
  });

  it("buildAvailableModels uses the injected hosted catalog as the hosted source", () => {
    const models = buildAvailableModels({ ...NO_KEYS, hostedCatalog: [CATALOG_ONLY] });
    // The catalog-only model surfaces even though it's absent from SUPPORTED_MODELS.
    expect(models).toContainEqual(CATALOG_ONLY);
    // With no BYOK keys, the hosted catalog is the whole cloud list.
    expect(models.every((m) => m.hosted === true)).toBe(true);
  });

  it("buildAvailableModels falls back to the static hosted subset when no catalog is given", () => {
    const models = buildAvailableModels(NO_KEYS);
    // Non-empty, and every static hosted entry classifies as MCPJam-provided.
    expect(models.length).toBeGreaterThan(0);
    expect(models.some((m) => isMCPJamProvidedModelMenuItem(m))).toBe(true);
  });

  it("renders the GPT-5.6 rows for an OpenAI key, as BYOK rather than free", () => {
    // A catalog without these ids, so what surfaces can only be the BYOK path
    // — the snapshot fallback serves them as hosted rows too.
    const models = buildAvailableModels({
      ...NO_KEYS,
      hasToken: (provider) => provider === "openai",
      hostedCatalog: [CATALOG_ONLY]
    });
    const byId = new Map(models.map((m) => [String(m.id), m]));

    for (const id of ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-luna"]) {
      const row = byId.get(id);
      expect(row, `${id} missing from the BYOK list`).toBeDefined();
      expect(row!.contextLength).toBe(1_050_000);
      // These ids are in the hosted catalog too, so the free/paid split rests
      // on the classifier being asked without a provider.
      expect(isMCPJamProvidedModelMenuItem(row!)).toBe(false);
    }
  });

  it("offers the GPT-6 family on an org OpenAI connection, on the org's key", () => {
    const models = buildAvailableModelsFromOrgConfig(
      {
        providers: [
          {
            id: "conn-openai",
            providerKey: "openai",
            enabled: true,
            hasSecret: true,
          },
        ],
      },
      [CATALOG_ONLY],
    );
    const byId = new Map(models.map((m) => [String(m.id), m]));

    for (const id of [
      "gpt-6.3-astra",
      "gpt-6.1-sol",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-6-astra",
    ]) {
      const row = byId.get(id);
      expect(row, `${id} missing from the org OpenAI list`).toMatchObject({
        provider: "openai",
        contextLength: 1_050_000,
        hosted: false,
        orgProvider: { providerKey: "openai", id: "conn-openai" },
      });
      expect(isMCPJamProvidedModelMenuItem(row!)).toBe(false);
    }
  });

  it("buildAvailableModelsFromOrgConfig uses the injected catalog for the hosted source", () => {
    const models = buildAvailableModelsFromOrgConfig(
      { providers: [] },
      [CATALOG_ONLY]
    );
    expect(models).toContainEqual(CATALOG_ONLY);
  });

  it("isMCPJamProvidedModelMenuItem trusts the hosted flag for catalog-only ids", () => {
    // Not in the static list, not an own-provider source — the flag decides.
    expect(isMCPJamProvidedModelMenuItem(CATALOG_ONLY)).toBe(true);
    // An own-provider (BYOK) model is never MCPJam-provided even if mis-flagged absent.
    expect(
      isMCPJamProvidedModelMenuItem({
        id: "some/model",
        name: "x",
        provider: "openrouter",
      })
    ).toBe(false);
  });

  it("getProviderDisplayName title-cases unknown catalog providers", () => {
    expect(getProviderDisplayName("sakana")).toBe("Sakana");
    // No hyphen in the catalog slug (`thinkingmachines/inkling`), and
    // `titleCaseProviderKey` splits only on [-_] — so this is the real output.
    // The hyphenated spelling pinned a name the product never generates.
    expect(getProviderDisplayName("thinkingmachines")).toBe("Thinkingmachines");
    // Known providers keep their curated names.
    expect(getProviderDisplayName("anthropic")).toBe("Anthropic");
    expect(getProviderDisplayName("nvidia")).toBe("NVIDIA");
  });

  it("keeps OpenRouter models with provider-prefixed ids under configured providers", () => {
    // Same id, two rows: the hosted one is MCPJam-provided, the OpenRouter one
    // is the user's own key, so the picker files them under different tabs.
    expect(
      isMCPJamProvidedModelMenuItem({
        id: "openai/gpt-5-mini",
        name: "GPT-5 Mini (Free)",
        provider: "openai",
      }),
    ).toBe(true);
    expect(
      isMCPJamProvidedModelMenuItem({
        id: "openai/gpt-5-mini",
        name: "openai/gpt-5-mini",
        provider: "openrouter",
      }),
    ).toBe(false);
  });
});

// BACK2-628: the reporter's own-provider list, in the order the picker builds
// it — providers sorted alphabetically, then SUPPORTED_MODELS order within
// each. Own-provider rows are never marked `disabled`, because availability is
// inferred from "the user has a key for this provider", not from what that key
// can actually reach.
const ownProviderModels: ModelDefinition[] = [
  { id: "claude-fable-5", name: "Claude Fable 5", provider: "anthropic" },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic" },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", provider: "anthropic" },
  { id: "gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
];

describe("pickOwnProviderModel", () => {
  it("prefers a known-good model over whatever sorts first", () => {
    const picked = pickOwnProviderModel(ownProviderModels);

    expect(picked?.id).toBe("claude-haiku-4-5");
  });

  it("restores the last own-provider model the user chose", () => {
    const picked = pickOwnProviderModel(ownProviderModels, "gpt-5-mini");

    expect(picked?.id).toBe("gpt-5-mini");
  });

  it("ignores a remembered model that is no longer available", () => {
    const picked = pickOwnProviderModel(ownProviderModels, "mistral-large-latest");

    expect(picked?.id).toBe("claude-haiku-4-5");
  });

  it("ignores a remembered model that is locked", () => {
    const picked = pickOwnProviderModel(
      [
        { ...ownProviderModels[3]!, disabled: true, disabledReason: "locked" },
        ownProviderModels[2]!,
      ],
      "gpt-5-mini"
    );

    expect(picked?.id).toBe("claude-haiku-4-5");
  });

  it("falls back to the first selectable row when nothing is recognized", () => {
    const picked = pickOwnProviderModel([
      { id: "custom:acme:big", name: "Big", provider: "custom" },
      { id: "custom:acme:small", name: "Small", provider: "custom" },
    ]);

    expect(picked?.id).toBe("custom:acme:big");
  });

  it("returns undefined when there is nothing selectable", () => {
    expect(pickOwnProviderModel([])).toBeUndefined();
    expect(
      pickOwnProviderModel([{ ...ownProviderModels[0]!, disabled: true }])
    ).toBeUndefined();
  });
});

describe("getDefaultModel", () => {
  it("does not fall through to list order for a BYOK-only anthropic list", () => {
    const picked = getDefaultModel(ownProviderModels.slice(0, 3));

    expect(picked.id).toBe("claude-haiku-4-5");
  });

  it("still prefers hosted models when they are present", () => {
    const picked = getDefaultModel([
      ...ownProviderModels,
      {
        id: "anthropic/claude-haiku-4.5",
        name: "Claude Haiku 4.5",
        provider: "anthropic",
        hosted: true,
      },
    ]);

    expect(picked.id).toBe("anthropic/claude-haiku-4.5");
  });
});

describe("own-provider model provenance", () => {
  it("marks all local provider selections even when their ids collide with hosted models", () => {
    const ollama = {
      id: "openai/gpt-5-nano",
      name: "local alias",
      provider: "ollama",
    };
    const models = buildAvailableModels({
      ...NO_KEYS,
      hostedCatalog: [],
      hasToken: () => true,
      isOllamaRunning: true,
      ollamaModels: [ollama],
      getOpenRouterSelectedModels: () => ["openai/gpt-5-nano"],
      customProviders: [
        {
          name: "acme",
          protocol: "openai-compatible",
          baseUrl: "https://example.com",
          modelIds: ["model"],
        },
      ],
    });
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.hosted, `${model.provider}/${model.id}`).toBe(false);
      expect(isMCPJamProvidedModelMenuItem(model)).toBe(false);
    }
    expect(ollama).not.toHaveProperty("hosted");
  });

  it("marks every dynamically configured org provider as BYOK", () => {
    const models = buildAvailableModelsFromOrgConfig(
      {
        providers: [
          {
            providerKey: "openrouter",
            enabled: true,
            hasSecret: true,
            selectedModels: ["openai/gpt-5-nano"],
          },
          {
            providerKey: "bedrock",
            enabled: true,
            hasSecret: true,
            selectedModels: ["amazon.nova-pro-v1:0"],
          },
          {
            providerKey: "ollama",
            enabled: true,
            hasSecret: false,
            baseUrl: "http://localhost:11434",
            modelIds: ["openai/gpt-5-nano"],
          },
          {
            providerKey: "custom:acme",
            enabled: true,
            hasSecret: false,
            baseUrl: "https://example.com",
            modelIds: ["model"],
          },
        ],
      },
      [],
    );
    expect(models).toHaveLength(4);
    for (const model of models) {
      expect(model.hosted, model.provider).toBe(false);
      expect(isMCPJamProvidedModelMenuItem(model)).toBe(false);
    }
  });
});
