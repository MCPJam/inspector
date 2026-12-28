/**
 * `mcpjam mcp --evals` serves the eval group the SDK names. Operations carry
 * no domain, so the group is a list, and this keeps it in step with the tools
 * this server lists: a new eval tool fails here until it is in the group or
 * named as belonging to another flow.
 */
import { describe, expect, it } from "vitest";
import { isOperationAvailable } from "@mcpjam/sdk/platform";
import {
  EVAL_TOOL_NAMES,
  localEvalToolNames,
  NOT_EVAL_TOOL_NAMES,
} from "@mcpjam/sdk/internal/mcp-surface";
import { PLATFORM_CATALOG_OPERATIONS } from "../src/tools/platformTools.js";

const hosted = new Set(PLATFORM_CATALOG_OPERATIONS.map(({ name }) => name));
const group = new Set<string>(EVAL_TOOL_NAMES);
const personaAndGoalTools = [
  "list_personas",
  "get_persona",
  "create_persona",
  "update_persona",
  "list_goals",
  "get_goal",
  "create_goal",
  "update_goal",
];

describe("the eval group local MCP serves", () => {
  it("has every eval tool this server lists, or names why not", () => {
    const missing = [...hosted].filter(
      (name) =>
        name.includes("eval") && !group.has(name) && !NOT_EVAL_TOOL_NAMES.has(name)
    );
    expect(missing).toEqual([]);
  });

  it("names only tools this server carries", () => {
    expect(EVAL_TOOL_NAMES.filter((name) => !hosted.has(name))).toEqual([]);
  });

  it("requires explicit local preview access for persona and goal tools", () => {
    const baseline = localEvalToolNames();
    const enabled = localEvalToolNames({ "evals-preview": true });
    expect(enabled.filter((name) => /persona|goal/.test(name))).toEqual(
      personaAndGoalTools
    );
    expect(localEvalToolNames({ "evals-preview": false })).toEqual(baseline);
    for (const name of personaAndGoalTools) {
      expect(baseline).not.toContain(name);
      expect(isOperationAvailable(name, {})).toBe(true);
    }
  });

  it("matches hosted availability with the additional local authoring gate", () => {
    for (const features of [
      {},
      { "github-checks": true },
      { "evals-preview": false },
      { "evals-preview": true },
    ]) {
      expect([...localEvalToolNames(features)].sort()).toEqual(
        EVAL_TOOL_NAMES.filter(
          (name) =>
            (!personaAndGoalTools.includes(name) || features["evals-preview"]) &&
            hosted.has(name) &&
            isOperationAvailable(name, features)
        ).sort()
      );
    }
    // A beta in the group is served only where its feature is on.
    expect(localEvalToolNames()).not.toContain("connect_eval_check_repo");
    expect(localEvalToolNames({ "github-checks": true })).toContain(
      "connect_eval_check_repo"
    );
    expect(localEvalToolNames()).not.toContain("get_eval_iteration_origin");
    expect(localEvalToolNames({ "evals-preview": false })).not.toContain(
      "get_eval_iteration_origin"
    );
    expect(localEvalToolNames({ "evals-preview": true })).toContain(
      "get_eval_iteration_origin"
    );
  });
});
