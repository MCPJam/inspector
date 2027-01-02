import { describe, expect, it } from "vitest";
import {
  checkStateOutputs,
  findInvalidSchemas,
  validateMockDefinition,
} from "@mcpjam/sdk/mocks";
import {
  createGoalOperation,
  createPersonaOperation,
  createSwarmOperation,
} from "@mcpjam/sdk/platform";
import { CLIENT_PARTS_DEFINITION } from "../definition.js";
import suite from "../swarm-suite.json";

describe("the client-parts definition", () => {
  it("passes the checks MCPJam runs before it stores a mock made from nothing", () => {
    expect(
      validateMockDefinition(CLIENT_PARTS_DEFINITION, { listedTools: [] }),
    ).toEqual({ ok: true, definition: CLIENT_PARTS_DEFINITION });
    expect(findInvalidSchemas(CLIENT_PARTS_DEFINITION)).toEqual([]);
    expect(checkStateOutputs(CLIENT_PARTS_DEFINITION, [])).toEqual([]);
  });
});

describe("the fixed swarm suite", () => {
  it("has three personas and one goal per client part", () => {
    expect(Object.keys(suite.personas)).toEqual([
      "explorer",
      "tuner",
      "approver",
    ]);
    expect(suite.goals.map((goal) => goal.part)).toEqual([
      "global-entry",
      "thread-entry",
      "quick-action",
      "settings",
      "mention",
      "form-question",
      "gated-write",
      "app-tool",
    ]);
    for (const goal of suite.goals)
      expect(Object.keys(suite.personas)).toContain(goal.persona);
  });

  // Parsing strips a field a schema doesn't know, so an equal result also
  // means the body carries nothing the strict REST routes would refuse.
  it("holds the bodies create_swarm, create_persona and create_goal take", () => {
    expect(createSwarmOperation.inputSchema.parse(suite.swarm)).toEqual(
      suite.swarm,
    );
    for (const persona of Object.values(suite.personas))
      expect(createPersonaOperation.inputSchema.parse(persona)).toEqual(
        persona,
      );
    for (const goal of suite.goals) {
      // Only the ids MCPJam assigns and the environment are added.
      const body = {
        ...goal.create,
        persona: "persona-id",
        swarm: "swarm-id",
        compose: { server: suite.mockName },
      };
      expect(createGoalOperation.inputSchema.parse(body)).toEqual(body);
    }
  });
});
