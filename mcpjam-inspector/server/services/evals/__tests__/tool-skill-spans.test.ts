/**
 * Every producer of a skill-tool span writes its `skill` (KES-1075): both
 * eval-trace wrappers through `TOOL_SPAN_FIELD_SOURCES`, and the eval
 * failure path, which builds its span from the open-call record.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { buildLiveEffectiveCapabilities } from "../../environments/effective-capabilities";
import { getEffectiveSkillToolsAndPrompt } from "../../../utils/computers/effective-skill-tools";
import {
  createAiSdkEvalTraceContext,
  finalizeAiSdkTraceOnFailure,
  registerAiSdkPrepareStep,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import { toolSpanFields } from "../tool-span-fields";

const runAt = 10_000;
const GOOD = {
  name: "good",
  uri: "skill://demo/good/SKILL.md",
  serverId: "srv_a",
};

/** The turn's real skill tools, with one Library skill. */
function skillTools() {
  return getEffectiveSkillToolsAndPrompt({
    ...buildLiveEffectiveCapabilities({}),
    standaloneSkills: [
      {
        ref: "deploy",
        skillId: "sk_d",
        name: "deploy",
        description: "Deploy the app.",
        content: "# Deploy",
        aggregateHash: "agg",
        files: [],
        channels: [],
      },
    ],
  }).tools as Record<string, unknown>;
}

/** A skill tool as a wrapper receives it: `_skillForInput` and an executor. */
function fakeSkillTool(execute: () => Promise<unknown>) {
  return { execute, _toolOrigin: "builtin", _skillForInput: () => GOOD };
}

afterEach(() => vi.restoreAllMocks());

describe("toolSpanFields", () => {
  it("carries the tool's skill beside the other sources' fields", () => {
    const fields = toolSpanFields({
      name: "loadSkill",
      tool: fakeSkillTool(async () => "ok"),
      toolCallId: "c1",
      input: { name: "good" },
      startedAt: runAt,
      outcome: { result: "ok" },
    });
    expect(fields.skill).toEqual(GOOD);
  });
});

describe("wrapToolSetForEvalTrace", () => {
  it("a loadSkill span names the skill", async () => {
    vi.spyOn(Date, "now").mockReturnValue(runAt);
    const ctx = createAiSdkEvalTraceContext(runAt);
    registerAiSdkPrepareStep(ctx, 0);
    const tools = wrapToolSetForEvalTrace(skillTools() as never, ctx) as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    await tools.loadSkill!.execute(
      { name: "deploy" },
      { toolCallId: "c1", messages: [] },
    );
    const span = ctx.recordedSpans.find((s) => s.id === "tool-c1");
    expect(span).toMatchObject({
      toolOrigin: "builtin",
      skill: { name: "deploy" },
    });
  });

  it("a failed call's companion error span carries no skill", async () => {
    vi.spyOn(Date, "now").mockReturnValue(runAt);
    const ctx = createAiSdkEvalTraceContext(runAt);
    registerAiSdkPrepareStep(ctx, 0);
    const tools = wrapToolSetForEvalTrace(
      {
        loadSkill: fakeSkillTool(async () => {
          throw new Error("boom");
        }),
      } as never,
      ctx,
    ) as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    await expect(
      tools.loadSkill!.execute({}, { toolCallId: "c2", messages: [] }),
    ).rejects.toThrow("boom");
    expect(ctx.recordedSpans.find((s) => s.id === "tool-c2")?.skill).toEqual(
      GOOD,
    );
    expect(
      ctx.recordedSpans.find((s) => s.id === "tool-err-c2"),
    ).not.toHaveProperty("skill");
  });
});

describe("wrapBackendToolsForTrace", () => {
  it("a loadSkill span names the skill", async () => {
    vi.spyOn(Date, "now").mockReturnValue(runAt);
    const spans: EvalTraceSpan[] = [];
    const tools = wrapBackendToolsForTrace(skillTools() as never, {
      runStartedAt: runAt,
      promptIndex: 0,
      stepIndex: 0,
      spans,
    }) as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    await tools.loadSkill!.execute({ name: "deploy" }, { toolCallId: "c3" });
    expect(spans.find((s) => s.category === "tool")).toMatchObject({
      toolName: "loadSkill",
      skill: { name: "deploy" },
    });
  });

  it("a call that names no skill writes the span as before", async () => {
    vi.spyOn(Date, "now").mockReturnValue(runAt);
    const spans: EvalTraceSpan[] = [];
    const tools = wrapBackendToolsForTrace(skillTools() as never, {
      runStartedAt: runAt,
      promptIndex: 0,
      stepIndex: 0,
      spans,
    }) as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    await tools.loadSkill!.execute({ name: "nope" }, { toolCallId: "c4" });
    const span = spans.find((s) => s.category === "tool");
    expect(span?.toolName).toBe("loadSkill");
    expect(span).not.toHaveProperty("skill");
  });
});

describe("finalizeAiSdkTraceOnFailure", () => {
  it("a call still open when the turn fails keeps its skill", async () => {
    vi.spyOn(Date, "now").mockReturnValue(runAt);
    const ctx = createAiSdkEvalTraceContext(runAt);
    registerAiSdkPrepareStep(ctx, 0);
    const tools = wrapToolSetForEvalTrace(
      { loadSkill: fakeSkillTool(() => new Promise(() => {})) } as never,
      ctx,
    ) as Record<
      string,
      { execute: (input: unknown, options: unknown) => Promise<unknown> }
    >;
    void tools.loadSkill!.execute({}, { toolCallId: "c5", messages: [] });
    // The wrapper registers the call once its trace context is attached.
    await vi.waitFor(() => expect(ctx.openTools.has("c5")).toBe(true));
    finalizeAiSdkTraceOnFailure(ctx, runAt + 5, {
      completedStepCount: 0,
      lastStepEndedAt: runAt,
    });
    expect(ctx.recordedSpans.find((s) => s.id === "tool-c5")).toMatchObject({
      status: "error",
      skill: GOOD,
    });
    expect(
      ctx.recordedSpans.find((s) => s.id === "tool-err-c5"),
    ).not.toHaveProperty("skill");
  });
});
