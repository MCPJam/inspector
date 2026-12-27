import { describe, it, expect } from "vitest";
import {
  appendToolCallsForPrompt,
  argumentsMatch,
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

describe("argumentsMatch", () => {
  it("returns true for empty expected args", () => {
    expect(argumentsMatch({}, { foo: "bar" })).toBe(true);
  });

  it("returns true when all expected keys match", () => {
    expect(
      argumentsMatch(
        { name: "test", value: 123 },
        { name: "test", value: 123, extra: "ignored" },
      ),
    ).toBe(true);
  });

  it("returns false when a key value differs", () => {
    expect(argumentsMatch({ name: "test" }, { name: "different" })).toBe(false);
  });

  it("returns false when expected key is missing from actual", () => {
    expect(argumentsMatch({ name: "test" }, {})).toBe(false);
  });

  it("handles nested objects", () => {
    expect(
      argumentsMatch(
        { config: { nested: true } },
        { config: { nested: true } },
      ),
    ).toBe(true);

    expect(
      argumentsMatch(
        { config: { nested: true } },
        { config: { nested: false } },
      ),
    ).toBe(false);
  });

  it("handles arrays", () => {
    expect(argumentsMatch({ items: [1, 2, 3] }, { items: [1, 2, 3] })).toBe(
      true,
    );

    expect(argumentsMatch({ items: [1, 2, 3] }, { items: [1, 2] })).toBe(false);
  });

  it("handles null and undefined", () => {
    expect(argumentsMatch({ value: null }, { value: null })).toBe(true);
    expect(argumentsMatch({ value: null }, { value: undefined })).toBe(false);
  });

  it("treats simple type placeholder strings as wildcard type checks", () => {
    expect(
      argumentsMatch(
        { text: "string", count: "number", ok: "boolean" },
        { text: "hello", count: 3, ok: false },
      ),
    ).toBe(true);
    expect(
      argumentsMatch(
        { payload: "object", items: "array", anything: "any" },
        { payload: { nested: true }, items: [1, 2], anything: "x" },
      ),
    ).toBe(true);
    expect(argumentsMatch({ text: "string" }, { text: 3 })).toBe(false);
  });
});

describe("matchToolCalls", () => {
  describe("negative tests (isNegativeTest=true)", () => {
    it("passes when no tools are called", () => {
      const result = matchToolCalls([], [], true);
      expect(result.passed).toBe(true);
      expect(result.missing).toEqual([]);
      expect(result.unexpected).toEqual([]);
      expect(result.argumentMismatches).toEqual([]);
    });

    it("fails when tools are called", () => {
      const actual: ToolCall[] = [{ toolName: "read_file", arguments: {} }];
      const result = matchToolCalls([], actual, true);
      expect(result.passed).toBe(false);
      expect(result.unexpected).toEqual(actual);
    });
  });

  describe("positive tests (default)", () => {
    it("fails when no tools are called but some expected", () => {
      const expected: ToolCall[] = [{ toolName: "read_file", arguments: {} }];
      const result = matchToolCalls(expected, []);
      expect(result.passed).toBe(false);
      expect(result.missing).toEqual(expected);
    });

    it("passes with exact tool match and matching arguments", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/test.txt" } },
      ];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/test.txt" } },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
      expect(result.missing).toEqual([]);
      expect(result.unexpected).toEqual([]);
      expect(result.argumentMismatches).toEqual([]);
    });

    it("passes when expected has empty args (matches any)", () => {
      const expected: ToolCall[] = [{ toolName: "read_file", arguments: {} }];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/anything.txt" } },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
    });

    it("passes when actual has extra args beyond expected", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/test.txt" } },
      ];
      const actual: ToolCall[] = [
        {
          toolName: "read_file",
          arguments: { path: "/test.txt", extra: "value" },
        },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
    });

    it("reports missing tool calls", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: {} },
        { toolName: "write_file", arguments: {} },
      ];
      const actual: ToolCall[] = [{ toolName: "read_file", arguments: {} }];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(false);
      expect(result.missing).toHaveLength(1);
      expect(result.missing[0].toolName).toBe("write_file");
    });

    it("reports unexpected tool calls", () => {
      const expected: ToolCall[] = [{ toolName: "read_file", arguments: {} }];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: {} },
        { toolName: "delete_file", arguments: {} },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true); // unexpected doesn't fail the test
      expect(result.unexpected).toHaveLength(1);
      expect(result.unexpected[0].toolName).toBe("delete_file");
    });

    it("reports argument mismatches", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/expected.txt" } },
      ];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/actual.txt" } },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(false);
      expect(result.argumentMismatches).toHaveLength(1);
      expect(result.argumentMismatches[0]).toEqual({
        toolName: "read_file",
        expectedArgs: { path: "/expected.txt" },
        actualArgs: { path: "/actual.txt" },
      });
    });

    it("passes when expected arguments use placeholder types", () => {
      const expected: ToolCall[] = [
        { toolName: "create_view", arguments: { elements: "string" } },
      ];
      const actual: ToolCall[] = [
        {
          toolName: "create_view",
          arguments: { elements: '[{"type":"rectangle"}]' },
        },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
      expect(result.argumentMismatches).toEqual([]);
    });

    it("handles multiple tool calls with some matching", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/a.txt" } },
        { toolName: "write_file", arguments: { path: "/b.txt" } },
      ];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/a.txt" } },
        { toolName: "write_file", arguments: { path: "/c.txt" } }, // wrong path
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(false);
      expect(result.missing).toEqual([]);
      expect(result.argumentMismatches).toHaveLength(1);
      expect(result.argumentMismatches[0].toolName).toBe("write_file");
    });

    it("handles duplicate tool names with different args", () => {
      const expected: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/first.txt" } },
        { toolName: "read_file", arguments: { path: "/second.txt" } },
      ];
      const actual: ToolCall[] = [
        { toolName: "read_file", arguments: { path: "/first.txt" } },
        { toolName: "read_file", arguments: { path: "/second.txt" } },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
    });

    it("handles null/undefined inputs gracefully", () => {
      // @ts-expect-error - testing runtime behavior
      const result1 = matchToolCalls(null, []);
      expect(result1.passed).toBe(false);
      expect(result1.missing).toEqual([]);

      // @ts-expect-error - testing runtime behavior
      const result2 = matchToolCalls([], null);
      expect(result2.passed).toBe(false);
    });

    it("matches tools regardless of order", () => {
      const expected: ToolCall[] = [
        { toolName: "tool_a", arguments: {} },
        { toolName: "tool_b", arguments: {} },
      ];
      const actual: ToolCall[] = [
        { toolName: "tool_b", arguments: {} },
        { toolName: "tool_a", arguments: {} },
      ];
      const result = matchToolCalls(expected, actual);
      expect(result.passed).toBe(true);
    });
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
