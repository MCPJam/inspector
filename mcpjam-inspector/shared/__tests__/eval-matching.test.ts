import { describe, it, expect } from "vitest";
import {
  appendToolCallsForPrompt,
  computeSkillAdherence,
  hasSkillTools,
  isSkillToolName,
  matchToolCalls,
  SKILL_TOOL_NAMES,
  summarizeRenderObservations,
  widgetCallToToolCall,
  widgetToolCallsToToolCalls,
  type ToolCall,
} from "../eval-matching.js";
import type {
  RunnerBrowserInteractionStep,
  RunnerWidgetRenderObservation,
} from "../eval-trace.js";

describe("matchToolCalls", () => {
  // The matching itself is checked in `evaluators/tests/matchers.property.test.ts`.
  it("returns the matcher's result under the names this app reads", () => {
    const wrong = { toolName: "read_file", arguments: { path: "/b.txt" } };
    const extra = { toolName: "delete_file", arguments: {} };
    const missing = { toolName: "write_file", arguments: {} };
    const expected = { toolName: "read_file", arguments: { path: "/a.txt" } };
    expect(matchToolCalls([expected, missing], [wrong, extra])).toEqual({
      missing: [missing],
      unexpected: [extra],
      argumentMismatches: [
        {
          toolName: "read_file",
          expectedArgs: { path: "/a.txt" },
          actualArgs: { path: "/b.txt" },
        },
      ],
      passed: false,
    });
    expect(matchToolCalls([], [extra]).passed).toBe(true);
    expect(matchToolCalls([], [extra], true).passed).toBe(false);
  });
});

describe("skill tool identification", () => {
  it("SKILL_TOOL_NAMES covers both delivery paths", () => {
    expect(SKILL_TOOL_NAMES).toContain("listSkills"); // cloud discovery
    expect(SKILL_TOOL_NAMES).toContain("loadSkill"); // both paths
    expect(SKILL_TOOL_NAMES).toContain("listSkillFiles"); // supporting files
    expect(SKILL_TOOL_NAMES).toContain("readSkillFile");
  });

  it("isSkillToolName is exact (no substring / non-skill tools)", () => {
    expect(isSkillToolName("loadSkill")).toBe(true);
    expect(isSkillToolName("listSkills")).toBe(true);
    expect(isSkillToolName("loadSkillFoo")).toBe(false);
    expect(isSkillToolName("save")).toBe(false);
    expect(isSkillToolName("bash")).toBe(false);
  });

  it("hasSkillTools detects any skill tool, across both paths", () => {
    expect(hasSkillTools(["bash", "save"])).toBe(false);
    expect(hasSkillTools(["bash", "listSkills"])).toBe(true); // cloud
    expect(hasSkillTools(["loadSkill"])).toBe(true); // local FS
    expect(hasSkillTools([])).toBe(false);
  });
});

describe("computeSkillAdherence", () => {
  const load = (name: string) => ({ toolName: "loadSkill", arguments: { name } });
  const act = (toolName: string) => ({ toolName, arguments: {} });

  it("returns undefined when there are no expected skills", () => {
    expect(computeSkillAdherence(undefined, [load("pdf")])).toBeUndefined();
    expect(computeSkillAdherence([], [load("pdf")])).toBeUndefined();
  });

  it("is adherent when every expected skill loads before the first action", () => {
    const res = computeSkillAdherence(
      ["pdf"],
      [act("listSkills"), load("pdf"), act("save")],
    );
    expect(res?.adherent).toBe(true);
    expect(res?.loadedBeforeFirstAction).toEqual(["pdf"]);
    expect(res?.loadedSkills).toEqual(["pdf"]);
  });

  it("is NOT adherent when the skill loads after the first action", () => {
    const res = computeSkillAdherence(["pdf"], [act("save"), load("pdf")]);
    expect(res?.adherent).toBe(false);
    expect(res?.loadedBeforeFirstAction).toEqual([]);
    // Still recorded as loaded (just too late).
    expect(res?.loadedSkills).toEqual(["pdf"]);
  });

  it("is NOT adherent when an expected skill is never loaded", () => {
    const res = computeSkillAdherence(["pdf", "viz"], [load("pdf"), act("save")]);
    expect(res?.adherent).toBe(false);
    expect(res?.loadedBeforeFirstAction).toEqual(["pdf"]);
  });

  it("treats skill tools as housekeeping (not the first action)", () => {
    // listSkills + loadSkill before an action → still adherent.
    const res = computeSkillAdherence(
      ["pdf"],
      [act("listSkills"), act("loadSkill" as never), load("pdf"), act("run")],
    );
    expect(res?.adherent).toBe(true);
  });
});

describe("summarizeRenderObservations", () => {
  const observation = (
    over: Partial<RunnerWidgetRenderObservation> = {},
  ): RunnerWidgetRenderObservation => ({
    toolCallId: "call-1",
    toolName: "show_map",
    serverId: "maps",
    status: "rendered",
    elapsedMs: 850,
    ts: 1700000000000,
    promptIndex: 0,
    ...over,
  });

  it("returns an empty array for absent/empty input", () => {
    expect(summarizeRenderObservations(undefined)).toEqual([]);
    expect(summarizeRenderObservations([])).toEqual([]);
  });

  it("keeps only the predicate-relevant fields and drops the screenshot", () => {
    const summaries = summarizeRenderObservations([
      observation({
        screenshotBase64: "aaaa",
        blockedRequests: ["https://blocked.example"],
        resourceUri: "ui://widget",
        consoleErrors: ["TypeError: boom"],
      }),
    ]);
    expect(summaries).toEqual([
      {
        toolCallId: "call-1",
        toolName: "show_map",
        serverId: "maps",
        status: "rendered",
        elapsedMs: 850,
        consoleErrors: ["TypeError: boom"],
      },
    ]);
  });

  it("omits consoleErrors when empty so absence stays meaningful", () => {
    const [summary] = summarizeRenderObservations([
      observation({ consoleErrors: [] }),
    ]);
    expect(summary).not.toHaveProperty("consoleErrors");
  });
});

describe("widget tool calls → transcript tool calls", () => {
  const step = (
    partial: Partial<RunnerBrowserInteractionStep>,
  ): RunnerBrowserInteractionStep => ({
    toolCallId: "tc",
    stepIndex: 0,
    promptIndex: 0,
    action: "left_click",
    elapsedMs: 1,
    ts: 0,
    ...partial,
  });

  it("widgetCallToToolCall maps name/args and coerces non-object args to {}", () => {
    expect(
      widgetCallToToolCall({ name: "checkout", args: { cartId: "c1" } }),
    ).toEqual({ toolName: "checkout", arguments: { cartId: "c1" } });
    // A non-object payload (sanitized `unknown`) must not corrupt arg matching.
    expect(widgetCallToToolCall({ name: "x", args: "oops" })).toEqual({
      toolName: "x",
      arguments: {},
    });
    expect(widgetCallToToolCall({ name: "y", args: null })).toEqual({
      toolName: "y",
      arguments: {},
    });
  });

  it("flattens widget calls across steps in order", () => {
    const calls = widgetToolCallsToToolCalls([
      step({
        widgetToolCalls: [
          { name: "a", args: {}, ok: true, elapsedMs: 1 },
          { name: "b", args: { k: 1 }, ok: true, elapsedMs: 1 },
        ],
      }),
      step({}), // no widget calls
      step({ widgetToolCalls: [{ name: "c", args: {}, ok: true, elapsedMs: 1 }] }),
    ]);
    expect(calls.map((c) => c.toolName)).toEqual(["a", "b", "c"]);
  });
});

describe("appendToolCallsForPrompt", () => {
  it("preserves an empty-bucket write so the turn index stays occupied", () => {
    const buckets: ToolCall[][] = [];
    appendToolCallsForPrompt(buckets, 0, []);
    expect(buckets[0]).toEqual([]);
  });
});
