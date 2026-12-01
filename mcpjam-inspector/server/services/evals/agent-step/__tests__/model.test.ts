import { describe, expect, it, vi } from "vitest";

const runUnifiedAssistantTurn = vi.hoisted(() => vi.fn());
vi.mock("../../../../utils/turn-execution", () => ({ runUnifiedAssistantTurn }));

import { hostedAgentStepModel } from "../model";
import type { HostedStepHandlerContext } from "../../step-handlers";

describe("the hosted agent step model", () => {
  it("fails with the backend's typed evidence, for the runner's infra check", async () => {
    const infra = { source: "backend_model" as const, code: "provider_error", httpStatus: 503 };
    runUnifiedAssistantTurn.mockImplementation(async (options: { onEngineError: (event: unknown) => void }) => {
      options.onEngineError({ message: "Model unavailable", infra, rawText: "", promptIndex: 0 });
      return { newMessages: [] };
    });
    const model = hostedAgentStepModel({
      endpointPath: "/stream",
      extraBodyFields: {},
      modelDefinition: { id: "m", provider: "openai" },
      modelId: "m",
      acc: { accumulatedUsage: {} },
    } as unknown as HostedStepHandlerContext);

    await expect(model({ system: "", prompt: "", signal: new AbortController().signal }))
      .rejects.toMatchObject({ message: "Model unavailable", infra });
  });
});
