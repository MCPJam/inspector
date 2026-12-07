/**
 * Contract tests for `resolveSyntheticModelSource` — the synthetic
 * runner's single source of truth for the three-way MCPJam vs cloud-BYOK
 * vs local-BYOK decision.
 *
 * Both `drainAssistantTurn` (turn dispatch) and the synthetic empty-session
 * persist fallback call this helper. Locking the shape here so the two
 * call sites can't drift.
 *
 * Scope: branches that DON'T require the Convex runtime resolver.
 * The local-runtime path (`resolveOrgProviderRuntime` Convex call) lives
 * in the same module as `resolveSyntheticModelSource`, so vitest's module
 * mock can't intercept the internal call (same-module calls bypass the
 * mock). That path is covered transitively by
 * `runner.dispatch.test.ts`, which mocks `resolveSyntheticModelSource`
 * itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ModelSelection } from "@mcpjam/sdk";
import type { ModelDefinition } from "@/shared/types";
import {
  buildSyntheticModelDefinition,
  matchOrgProviderForModelId,
  resolveHostModelDefinition,
  resolveSyntheticModelSource,
} from "../org-model-config";
import {
  __resetHostedModelCatalogForTests,
  __setHostedCatalogForTests,
} from "../../services/hosted-model-catalog";

// A hosted model the dynamic backend catalog knows about but the static seed
// (MCPJAM_PROVIDED_MODEL_IDS) does NOT — i.e. a backend bulk-add the inspector
// hasn't shipped a seed for. This is the case the whole dynamic-catalog PR
// exists for; a seed id would classify identically under the legacy check.
const CATALOG_ONLY_MODEL = "futurevendor/brand-new-model";

describe("resolveSyntheticModelSource", () => {
  afterEach(() => {
    __resetHostedModelCatalogForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("leaves Responses-only gateway admission to the Codex broker and checks text APIs for chat", async () => {
    const modelId = "custom:qa-gateway/gpt-5-nano";
    const selection: ModelSelection = {
      source: "org",
      modelId,
      connectionRef: { kind: "orgProvider", id: "qa-connection" },
      fallback: { provider: "none", model: "none" },
    };
    const args = {
      projectId: "qa-project",
      modelDefinition: buildSyntheticModelDefinition(modelId),
      modelSelection: selection,
      modelWorkload: {
        purpose: "chat" as const,
        hasTools: true,
        hasUserImages: false,
      },
    };
    vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example.test");
    const fetchMock = vi.fn(async () =>
      Response.json(
        { code: "capability_missing", error: "A text chat API is required." },
        { status: 400 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveSyntheticModelSource({ ...args, harness: "codex" }))
      .resolves.toEqual({
        source: "byok",
        orgRuntime: { runtimeLocation: "cloud", providerKey: "custom:qa-gateway" },
      });
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(resolveSyntheticModelSource(args)).rejects.toMatchObject({
      code: "capability_missing",
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://backend.example.test/stream/org/resolve",
      expect.objectContaining({
        body: JSON.stringify({
          projectId: args.projectId,
          providerKey: "custom:qa-gateway",
          model: modelId,
          modelSelection: selection,
          modelWorkload: args.modelWorkload,
        }),
      }),
    );
  });

  it.each([undefined, true, false])(
    "resolves bare hosted aliases with hosted=%s consistently with chat",
    async (hosted) => {
      const result = await resolveSyntheticModelSource({
        modelDefinition: {
          id: "gpt-5-nano",
          name: "GPT",
          provider: "openai",
          hosted,
        },
        projectId: "proj-1",
      });
      expect(result.source).toBe(hosted === false ? "byok" : "mcpjam");
    },
  );

  it("uses the OpenRouter key for an explicit own-provider selection with a hosted id", async () => {
    const result = await resolveSyntheticModelSource({
      modelDefinition: {
        id: "openai/gpt-5-nano",
        name: "GPT",
        provider: "openrouter",
        hosted: false,
      },
      projectId: "proj-1",
    });
    expect(result).toEqual({
      source: "byok",
      orgRuntime: { runtimeLocation: "cloud", providerKey: "openrouter" },
    });
  });

  it("returns `mcpjam` source with no orgRuntime for static-seed models", async () => {
    const result = await resolveSyntheticModelSource({
      modelDefinition: {
        id: "openai/gpt-oss-120b",
        name: "JAM model",
        provider: "openai",
      } as ModelDefinition,
      projectId: "proj-1",
    });

    expect(result).toEqual({ source: "mcpjam" });
  });

  it("dispatches a catalog-only model (absent from the seed) to `mcpjam` once the catalog is warm", async () => {
    // Guards the swap at org-model-config.ts (isMCPJamProvidedModel →
    // isHostedCatalogModel). Reverting it would make this catalog-only id fall
    // through to BYOK key derivation and throw here — the seed-only test above
    // would NOT catch that regression.
    __setHostedCatalogForTests([CATALOG_ONLY_MODEL]);

    const result = await resolveSyntheticModelSource({
      modelDefinition: {
        id: CATALOG_ONLY_MODEL,
        name: "Future JAM model",
        provider: "openai",
      } as ModelDefinition,
      projectId: "proj-1",
    });

    expect(result).toEqual({ source: "mcpjam" });
  });

  it("a catalog-only model is NOT mcpjam on a cold catalog (byte-identical to the legacy seed-only check)", async () => {
    // Cold start / catalog unreachable = pre-service behavior: a non-seed id
    // must fall through to BYOK. `futurevendor/...` isn't local-runtime
    // eligible and isn't `custom:`, so it short-circuits to cloud BYOK without
    // a Convex round-trip (no CONVEX_HTTP_URL needed).
    const result = await resolveSyntheticModelSource({
      modelDefinition: {
        id: CATALOG_ONLY_MODEL,
        name: "Future JAM model",
        provider: "openai",
      } as ModelDefinition,
      projectId: "proj-1",
    });

    expect(result.source).toBe("byok");
  });

  it("returns `byok` + cloud orgRuntime for non-MCPJam providers that aren't local-runtime-eligible (no Convex round-trip)", async () => {
    // anthropic isn't in LOCAL_RUNTIME_ELIGIBLE_PROVIDERS and doesn't start
    // with `custom:`, so the resolver short-circuits to cloud without
    // hitting Convex. The test runs without CONVEX_HTTP_URL set on purpose
    // — if the short-circuit ever regresses, the test will fail with
    // "CONVEX_HTTP_URL is not set" rather than a silent behavior change.
    const result = await resolveSyntheticModelSource({
      modelDefinition: {
        id: "claude-3-5-sonnet-latest",
        name: "Claude",
        provider: "anthropic",
      } as ModelDefinition,
      projectId: "proj-1",
    });

    expect(result.source).toBe("byok");
    expect(result.orgRuntime).toEqual({
      runtimeLocation: "cloud",
      providerKey: "anthropic",
    });
  });

  it("throws on deriveOrgProviderKey failure (e.g. custom provider missing customProviderName)", async () => {
    await expect(
      resolveSyntheticModelSource({
        modelDefinition: {
          id: "custom-thing",
          name: "Custom",
          provider: "custom",
          // intentionally no customProviderName
        } as ModelDefinition,
        projectId: "proj-1",
      })
    ).rejects.toThrow(/derive org provider key/i);
  });
});

describe("buildSyntheticModelDefinition", () => {
  it.each(["gpt-5-nano", "openai/gpt-5-nano", "custom:acme:model"])(
    "preserves a pinned BYOK override for %s without mutating catalog definitions",
    (id) => {
      const legacy = buildSyntheticModelDefinition(id);
      expect(buildSyntheticModelDefinition(id, { hosted: false })).toEqual({
        ...legacy,
        hosted: false,
      });
      expect(buildSyntheticModelDefinition(id)).toEqual(legacy);
      expect(legacy.hosted).not.toBe(false);
    },
  );

  it("returns the catalog definition unchanged for a SUPPORTED_MODELS (BYOK) id", () => {
    // BYOK static entries still carry contextLength. Hosted models are no
    // longer in SUPPORTED_MODELS — their metadata comes from the live catalog.
    const result = buildSyntheticModelDefinition("gpt-5");
    expect(result.id).toBe("gpt-5");
    expect(result.provider).toBe("openai");
    expect(result.contextLength).toBeDefined();
  });

  it("reads a bare GPT-6 id as OpenAI, not as an Ollama tag", () => {
    // A bare id the catalog does not know falls through to the Ollama rule.
    expect(buildSyntheticModelDefinition("gpt-6.1-sol").provider).toBe(
      "openai",
    );
  });

  it("parses custom:NAME/... into provider='custom' + customProviderName", () => {
    const result = buildSyntheticModelDefinition(
      "custom:my-provider/some-model"
    );
    expect(result).toEqual({
      id: "custom:my-provider/some-model",
      name: "custom:my-provider/some-model",
      provider: "custom",
      customProviderName: "my-provider",
    });
  });

  it("parses picker-minted custom:NAME:MODEL ids — slug stops at the first colon", () => {
    // Both model builders mint `custom:<slug>:<modelId>` (see
    // buildAvailableModels / buildAvailableModelsFromOrgConfig in
    // model-helpers); deriveOrgProviderKey must get back `custom:<slug>`,
    // not `custom:<slug>:<modelId>`.
    const result = buildSyntheticModelDefinition("custom:acme:acme-large");
    expect(result).toEqual({
      id: "custom:acme:acme-large",
      name: "custom:acme:acme-large",
      provider: "custom",
      customProviderName: "acme",
    });
    // Model segment may itself contain a slash.
    expect(
      buildSyntheticModelDefinition("custom:acme:meta/llama-3.1")
        .customProviderName
    ).toBe("acme");
  });

  it("derives provider from prefix for non-catalog known prefixes", () => {
    expect(
      buildSyntheticModelDefinition("anthropic/claude-3.5-sonnet").provider
    ).toBe("anthropic");
    expect(
      buildSyntheticModelDefinition("meta-llama/llama-3.1-405b").provider
    ).toBe("meta");
    expect(buildSyntheticModelDefinition("x-ai/grok-4").provider).toBe("xai");
    expect(buildSyntheticModelDefinition("ollama/llama-3:8b").provider).toBe(
      "ollama"
    );
  });

  it("derives provider='bedrock' for bare Bedrock-shaped ids", () => {
    // Org Bedrock models surface bare inference-profile ids in the picker,
    // so scenario runtime configs store them without a "bedrock/" prefix.
    expect(
      buildSyntheticModelDefinition(
        "us.anthropic.claude-sonnet-4-5-20250929-v1:0"
      )
    ).toEqual({
      id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      name: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      provider: "bedrock",
    });
    // No geo prefix
    expect(buildSyntheticModelDefinition("amazon.nova-pro-v1:0").provider).toBe(
      "bedrock"
    );
    // Hyphenated geo prefix
    expect(
      buildSyntheticModelDefinition(
        "us-gov.anthropic.claude-3-5-haiku-20241022-v1:0"
      ).provider
    ).toBe("bedrock");
    // Legacy ids without a ":N" revision suffix
    expect(buildSyntheticModelDefinition("anthropic.claude-v2").provider).toBe(
      "bedrock"
    );
    expect(
      buildSyntheticModelDefinition("amazon.titan-tg1-large").provider
    ).toBe("bedrock");
    // Bedrock ARNs (inference profiles, imported models) — any AWS partition
    expect(
      buildSyntheticModelDefinition(
        "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-pro-v1:0"
      ).provider
    ).toBe("bedrock");
    expect(
      buildSyntheticModelDefinition(
        "arn:aws-us-gov:bedrock:us-gov-west-1:123456789012:inference-profile/us-gov.anthropic.claude-3-5-haiku-20241022-v1:0"
      ).provider
    ).toBe("bedrock");
  });

  it("falls back to provider='ollama' for bare ids (no slash, no recognized prefix)", () => {
    // Catalog never carries bare ids today, so the realistic BYOK case is
    // an Ollama-style local model stored on a scenario runtime config.
    const result = buildSyntheticModelDefinition("llama-3:8b");
    expect(result).toEqual({
      id: "llama-3:8b",
      name: "llama-3:8b",
      provider: "ollama",
    });
    // Ollama ids with dots/tags must not be mistaken for Bedrock ids.
    expect(buildSyntheticModelDefinition("llama3.1:8b").provider).toBe(
      "ollama"
    );
    expect(buildSyntheticModelDefinition("qwen2.5:7b-instruct").provider).toBe(
      "ollama"
    );
    expect(buildSyntheticModelDefinition("mistral:latest").provider).toBe(
      "ollama"
    );
  });

  it("falls back to provider='ollama' when the prefix isn't in the catalog map", () => {
    // Unknown-prefix BYOK ids are vanishingly rare in practice but still
    // get a sensible default that deriveOrgProviderKey can act on.
    const result = buildSyntheticModelDefinition(
      "experimentalprovider/some-model"
    );
    expect(result.provider).toBe("ollama");
  });

  it("throws on an empty/whitespace modelId instead of misclassifying it as Ollama", () => {
    // An unpinned host persists modelId "" — pre-guard this fell into the
    // bare-id branch, produced a bogus ollama definition, and the failure
    // surfaced many hops later as an opaque backend "model is required".
    expect(() => buildSyntheticModelDefinition("")).toThrow(
      /no model selected/i
    );
    expect(() => buildSyntheticModelDefinition("   ")).toThrow(
      /no model selected/i
    );
  });
});

describe("matchOrgProviderForModelId", () => {
  const ORG_CONFIG = {
    providers: [
      { providerKey: "anthropic", apiKey: "sk-x" },
      {
        providerKey: "openrouter",
        apiKey: "sk-or",
        selectedModels: ["anthropic/claude-3.5-sonnet", "qwen/qwen-2.5-72b"],
      },
      {
        providerKey: "bedrock",
        apiKey: "aws",
        selectedModels: ["amazon.nova-micro-v1:0"],
      },
      {
        providerKey: "ollama",
        baseUrl: "http://10.0.0.5:11434",
        modelIds: ["llama3.2"],
      },
      {
        providerKey: "custom:acme",
        baseUrl: "https://llm.acme.dev/v1",
        modelIds: ["acme-large"],
      },
    ],
  };

  it("resolves vendor-prefixed OpenRouter selections to provider='openrouter', not the native vendor", () => {
    // The whole point: `anthropic/claude-3.5-sonnet` as an org OpenRouter
    // selection must NOT route to the org's anthropic key.
    expect(
      matchOrgProviderForModelId(ORG_CONFIG, "anthropic/claude-3.5-sonnet")
    ).toEqual({
      id: "anthropic/claude-3.5-sonnet",
      name: "anthropic/claude-3.5-sonnet",
      provider: "openrouter",
      hosted: false,
    });
  });

  it("matches bedrock/ollama list entries to their providers", () => {
    expect(
      matchOrgProviderForModelId(ORG_CONFIG, "amazon.nova-micro-v1:0")?.provider
    ).toBe("bedrock");
    expect(matchOrgProviderForModelId(ORG_CONFIG, "llama3.2")?.provider).toBe(
      "ollama"
    );
  });

  it("matches custom ids with the custom:<slug>: prefix stripped", () => {
    expect(
      matchOrgProviderForModelId(ORG_CONFIG, "custom:acme:acme-large")
    ).toEqual({
      id: "custom:acme:acme-large",
      name: "custom:acme:acme-large",
      provider: "custom",
      customProviderName: "acme",
      hosted: false,
    });
  });

  it("returns null when no provider lists the id", () => {
    expect(
      matchOrgProviderForModelId(ORG_CONFIG, "google/gemini-9000")
    ).toBeNull();
  });
});

describe("resolveHostModelDefinition", () => {
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;
  const originalInspectorServiceToken = process.env.INSPECTOR_SERVICE_TOKEN;

  afterEach(() => {
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }

    if (originalInspectorServiceToken === undefined) {
      delete process.env.INSPECTOR_SERVICE_TOKEN;
    } else {
      process.env.INSPECTOR_SERVICE_TOKEN = originalInspectorServiceToken;
    }

    vi.unstubAllGlobals();
  });

  it("returns the catalog definition without needing a projectId", async () => {
    // A BYOK static hit resolves by shape alone; hosted ids now resolve their
    // metadata from the live catalog, not SUPPORTED_MODELS.
    const result = await resolveHostModelDefinition({
      modelId: "gpt-5",
    });
    expect(result.provider).toBe("openai");
    expect(result.contextLength).toBeDefined();
  });

  it("resolves custom:-prefixed ids by shape alone (no org fetch)", async () => {
    const result = await resolveHostModelDefinition({
      modelId: "custom:acme:acme-large",
      // No projectId — must still resolve correctly from the id shape.
    });
    expect(result).toEqual({
      id: "custom:acme:acme-large",
      name: "custom:acme:acme-large",
      provider: "custom",
      customProviderName: "acme",
    });
  });

  it("resolves Bedrock-shaped ids by shape alone (no org fetch)", async () => {
    const result = await resolveHostModelDefinition({
      modelId: "amazon.nova-micro-v1:0",
    });
    expect(result.provider).toBe("bedrock");
  });

  it("falls back to shape inference when no projectId is available", async () => {
    const result = await resolveHostModelDefinition({
      modelId: "anthropic/claude-3.5-sonnet",
      projectId: null,
    });
    // Without org config there is no way to know this is an OpenRouter
    // selection — the native-vendor guess is the documented fallback.
    expect(result.provider).toBe("anthropic");
  });

  it("prefers org-config OpenRouter matches over catalog hits for ambiguous ids", async () => {
    process.env.CONVEX_HTTP_URL = "https://convex.example";
    process.env.INSPECTOR_SERVICE_TOKEN = "service-token";

    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          providers: [
            {
              providerKey: "openrouter",
              selectedModels: ["anthropic/claude-haiku-4.5"],
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await resolveHostModelDefinition({
      modelId: "anthropic/claude-haiku-4.5",
      projectId: "project-openrouter-catalog-overlap",
      auth: { authHeader: "Bearer user-token" },
    });

    expect(result).toEqual({
      id: "anthropic/claude-haiku-4.5",
      name: "anthropic/claude-haiku-4.5",
      provider: "openrouter",
      hosted: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
