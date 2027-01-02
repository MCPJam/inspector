import { ALL_OPERATIONS } from "@mcpjam/sdk/platform";
import { describe, expect, it } from "vitest";
import { withListedInputSchema } from "../src/tools/listedInputSchema.js";

function tool(name: string) {
  const operation = ALL_OPERATIONS.find((op) => op.name === name);
  if (!operation) throw new Error(name);
  return withListedInputSchema(operation.inputSchema)["~standard"];
}

const target = { target: "draft-2020-12" } as const;

describe("listed tool inputs", () => {
  it.each([
    ["get_study", "study", "scenario"],
    ["list_study_sessions", "study", "scenario"],
    ["get_study_session", "study", "scenario"],
    ["get_study_metrics", "study", "scenario"],
    ["get_study_usage", "study", "scenario"],
    ["list_study_findings", "study", "scenario"],
    ["get_study_signals", "study", "scenario"],
    ["get_study_insights", "study", "scenario"],
    ["get_goal", "goalId", "journey"],
    ["list_goal_runs", "goalId", "journey"],
    ["get_swarm_run_insights", "swarmRun", "wave"],
  ])("requires the visible selector on %s", (name, current, legacy) => {
    const listed = tool(name).jsonSchema.input(target);
    expect(listed.required).toContain(current);
    expect(listed.properties).not.toHaveProperty(legacy);
    expect(listed.properties).toMatchObject({ [current]: { pattern: "\\S" } });
  });

  it("keeps existing requirements and optional selectors", () => {
    expect(tool("get_study_session").jsonSchema.input(target).required).toContain("session");
    expect(tool("unpublish_study").jsonSchema.input(target).required).not.toContain("study");
  });

  it("keeps accepting older callers", async () => {
    const schema = tool("get_study");
    schema.jsonSchema.input(target);
    expect(await schema.validate({ scenario: "s" })).toEqual({ value: { scenario: "s" } });
  });

  it("distinguishes trimmed filters from untrimmed strings", () => {
    const listed = tool("list_chat_sessions").jsonSchema.input(target);
    expect(listed.properties).toMatchObject({ status: { pattern: "\\S" } });
    expect(listed.properties).not.toHaveProperty("cursor.pattern");
  });
});
