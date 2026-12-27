import { afterEach, describe, expect, it, vi } from "vitest";
import { buildModelDefinition } from "../evals-runner";
import { swarmTargetModelDefinition } from "../sessionSimulation/swarm-runner";

const modelId = "vendor/router";
const providers = [
  { providerKey: "openrouter", selectedModels: [modelId] },
  { providerKey: "ollama", modelIds: ["llama3.2"] },
];

describe("bare Swarm targets", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    [modelId, providers, "openrouter"],
    [modelId, [], "ollama"],
    ["llama3.2", providers, "ollama"],
  ] as const)("routes %s with %j to %s", async (id, rows, provider) => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example");
    const fetchOrg = vi.fn(async () =>
      Response.json({ ok: true, providers: rows }),
    );
    vi.stubGlobal("fetch", fetchOrg);
    const context = {
      projectId: "routing-" + provider + id,
      bearerToken: "test",
    };
    expect(
      await swarmTargetModelDefinition({ modelId: id }, context),
    ).toMatchObject({ id, provider });
    expect(fetchOrg).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test" }),
        body: JSON.stringify({ projectId: context.projectId }),
      }),
    );
    expect(
      await swarmTargetModelDefinition(
        {
          modelId: id,
          hosted: true,
          resolvedSelection: { source: "legacy", modelId: id },
        },
        context,
      ),
    ).toMatchObject({ provider, hosted: false });
  });

  it("keeps a pinned hosted target on its hosted provider", async () => {
    const fetchOrg = vi.fn();
    vi.stubGlobal("fetch", fetchOrg);
    expect(
      await swarmTargetModelDefinition(
        { modelId: "anthropic/claude-haiku-4.5", hosted: true },
        { projectId: "hosted", bearerToken: "test" },
      ),
    ).toMatchObject({ provider: "anthropic", hosted: true });
    expect(fetchOrg).not.toHaveBeenCalled();
  });
});

describe("environment Eval provider projection", () => {
  const test = { title: "example", model: modelId, provider: "ollama" };
  const context = {
    projectEnvironmentId: "env",
    orgModelConfig: { providers },
  };

  it("corrects a guessed Ollama provider only for environment runs", () => {
    expect(buildModelDefinition(test, context)).toMatchObject({
      provider: "openrouter",
      hosted: false,
    });
    expect(
      buildModelDefinition(test, { orgModelConfig: { providers } }).provider,
    ).toBe("ollama");
    expect(
      buildModelDefinition(test, {
        ...context,
        modelApiKeys: { ollama: "test" },
      }).provider,
    ).toBe("ollama");
    expect(
      buildModelDefinition({ ...test, provider: "azure" }, context).provider,
    ).toBe("azure");
  });

  it("retains the custom provider name for the execution lookup", () => {
    expect(
      buildModelDefinition(test, {
        ...context,
        orgModelConfig: {
          providers: [{ providerKey: "custom:acme", modelIds: [modelId] }],
        },
      }),
    ).toMatchObject({ provider: "custom", customProviderName: "acme" });
  });

  it("keeps saved choices, but resolves own-key legacy ids", () => {
    expect(
      buildModelDefinition(
        {
          ...test,
          selection: {
            modelId,
            source: "local",
            connectionRef: { kind: "localProvider", providerKey: "ollama" },
            fallback: { provider: "none", model: "none" },
          },
        },
        context,
      ).provider,
    ).toBe("ollama");
    expect(
      buildModelDefinition(
        {
          ...test,
          legacySelection: { modelId, source: "legacy" },
        },
        context,
      ),
    ).toMatchObject({ provider: "openrouter", hosted: false });
  });
});
