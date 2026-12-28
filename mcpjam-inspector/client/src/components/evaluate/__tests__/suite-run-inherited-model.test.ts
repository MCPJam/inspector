import { describe, expect, it } from "vitest";
import type { ModelDefinition } from "@/shared/types";
import { runClientDefault } from "../suite-run-inherited-model";

const hosted = {
  config: { modelId: "anthropic/claude-haiku-5.5" },
};
const orgModel: ModelDefinition = {
  id: "gpt-5",
  name: "GPT-5",
  provider: "openai",
  hosted: false,
  orgProvider: { providerKey: "openai", id: "connection" },
};

describe("inherited Evaluate model under the organization key policy", () => {
  it("uses the only eligible organization connection for this run", () => {
    expect(runClientDefault(hosted, [orgModel], true)).toMatchObject({
      current: orgModel,
      override: {
        modelId: "openai/gpt-5",
        selection: {
          source: "org",
          connectionRef: { kind: "orgProvider", id: "connection" },
        },
      },
    });
  });

  it("leaves the choice open with no eligible model or two eligible connections", () => {
    const unavailable = { ...orgModel, disabled: true };
    const otherConnection = {
      ...orgModel,
      orgProvider: { providerKey: "openai", id: "another-connection" },
    };
    expect(runClientDefault(hosted, [unavailable], true)).toEqual({});
    expect(runClientDefault(hosted, [orgModel, otherConnection], true)).toEqual({});
  });

  it("does not override when the agent cannot run the only organization model", () => {
    expect(runClientDefault({
      config: { ...hosted.config, agentLoop: "claude-code" },
    }, [orgModel], true)).toEqual({});
  });

  it("preserves an inherited organization selection, including an unavailable one", () => {
    const { override } = runClientDefault(hosted, [orgModel], true);
    if (!override) throw new Error("Expected a single eligible organization model");
    const orgHost = { config: { modelId: override.modelId, modelSelection: override.selection } };
    expect(runClientDefault(orgHost, [orgModel], true)).toEqual({ current: orgModel });
    const otherConnection = {
      ...orgModel,
      orgProvider: { providerKey: "openai", id: "another-connection" },
    };
    expect(runClientDefault(orgHost, [otherConnection], true)).toEqual({});
  });

  it("leaves the default alone on an older backend that cannot launch the override", () => {
    expect(runClientDefault(hosted, [orgModel], false)).toEqual({});
  });
});
