import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  evaluateToolCalls,
  isSkillToolName,
  type EvalMatchOptions,
  type PredicateResult,
} from "@/shared/eval-matching";
import type { PromptTurn } from "@/shared/steps";
import {
  buildEvalIterationVerdict,
  type EvalIterationVerdictInput,
} from "../iteration-verdict";
import {
  addUsageTotals,
  copyUsageTotals,
  evaluateMultiTurnResults,
  type ToolCall,
  type UsageTotals,
} from "../types";

type RecordedCall = ToolCall & { toolCallId: string };

const TOOLS = ["read", "write", "loadSkill"];

function drawRun(draw: Draw) {
  let calls = 0;
  const args = () => draw.pick([{}, { x: 1 }]);
  const toolErrors: { toolCallId: string }[] = [];
  const turns: PromptTurn[] = [];
  const byPrompt: RecordedCall[][] = [];
  const last = draw.choice(2);
  for (let turn = 0; turn <= last; turn++) {
    turns.push({
      id: `turn-${turn}`,
      prompt: `prompt ${turn}`,
      expectedToolCalls: draw.list(2, () => ({
        toolName: draw.pick(TOOLS),
        arguments: args(),
      })),
      ...(draw.choice(5) === 5
        ? {
            pinnedToolCall: {
              serverName: "s",
              toolName: "read",
              arguments: {},
            },
          }
        : {}),
    });
    byPrompt.push(
      draw.list(4, () => {
        const toolCallId = `call-${calls++}`;
        if (draw.choice(2) === 2) toolErrors.push({ toolCallId });
        return { toolName: draw.pick(TOOLS), arguments: args(), toolCallId };
      }),
    );
  }
  const options: EvalMatchOptions = {
    maxExtraToolCalls: draw.pick([null, 0, 1]),
    toolCallOrder: draw.pick(["ignore", "strict", "superset"] as const),
  };
  const skillToolsActive = draw.choice(1) === 1;
  const negative = draw.choice(4) === 4;
  draw.note(
    JSON.stringify({
      turns,
      byPrompt,
      toolErrors,
      options,
      skillToolsActive,
      negative,
    }),
  );
  return { turns, byPrompt, toolErrors, options, skillToolsActive, negative };
}

describe("evaluateMultiTurnResults", () => {
  it("passes exactly when every turn the model drove passes on its own", async () => {
    const report = await checkProperty(
      (draw) => {
        const run = drawRun(draw);
        const { options, negative } = run;
        const before = structuredClone(run);
        const failedIds = new Set(run.toolErrors.map((e) => e.toolCallId));
        const result = evaluateMultiTurnResults(
          run.turns,
          run.byPrompt,
          negative,
          options,
          {
            skillToolsActive: run.skillToolsActive,
            toolErrors: run.toolErrors,
          },
        );

        const right = run.turns.map((turn, index) => {
          if (turn.pinnedToolCall) return true;
          const named = turn.expectedToolCalls.map((call) => call.toolName);
          // Loading a skill is not a task action, unless the turn asks for it.
          const calls = run.byPrompt[index]!.filter(
            ({ toolName }) =>
              !run.skillToolsActive ||
              !isSkillToolName(toolName) ||
              named.includes(toolName),
          );
          if (calls.length < run.byPrompt[index]!.length)
            draw.saw("skill call");
          if (negative) return calls.length === 0;
          const graded = calls.map((call) => ({
            ...call,
            failed: failedIds.has(call.toolCallId),
          }));
          // The matcher alone calls silence a failure; a turn that asks for
          // nothing is happy with it.
          if (named.length + calls.length === 0) return true;
          return evaluateToolCalls(turn.expectedToolCalls, graded, options)
            .passed;
        });
        const got = result.promptSummaries.map((summary) => summary.passed);
        if (got.join() !== right.join()) return "each turn stands on its own";
        if (result.passed !== !right.includes(false)) return "all turns count";
        if (result.failedTurnCount !== right.filter((ok) => !ok).length)
          return "failed turns are counted";
        if ((result.firstFailedTurnIndex ?? -1) !== right.indexOf(false))
          return "the first failed turn is named";
        draw.saw(`${result.passed ? "passed" : "failed"} ${negative}`);

        if (JSON.stringify(run) !== JSON.stringify(before))
          return "the recorded calls are left as they were";
        const all = run.byPrompt.flat();
        if (
          result.toolsCalled.length !== all.length ||
          result.toolsCalled.some((call, index) => call !== all[index])
        )
          return "every call is listed once, in order";
        if (!result.unexpected.every((call) => all.some((one) => one === call)))
          return "extra calls are the recorded ones, without a grading mark";
        for (const retry of result.retries ?? []) {
          draw.saw("retry");
          const first = all[retry.actualIndex]!;
          const second = all[retry.retriedByIndex]!;
          const same = (call: ToolCall) =>
            JSON.stringify([call.toolName, call.arguments]);
          if (
            retry.actualIndex >= retry.retriedByIndex ||
            !failedIds.has(first.toolCallId) ||
            same(first) !== same(second) ||
            same(first) !== same(retry)
          )
            return "a retry points from a failed call to the same call later";
        }
      },
      { runs: 10_000, seed: 1 },
    );
    for (const kind of [
      "passed false",
      "failed false",
      "passed true",
      "failed true",
    ])
      expect(report.saw[kind]).toBeGreaterThan(200);
    expect(report.saw["retry"]).toBeGreaterThan(300);
    expect(report.saw["skill call"]).toBeGreaterThan(300);
  });
});

describe("buildEvalIterationVerdict", () => {
  const check = (
    role: "gating" | "advisory",
    passed: boolean,
  ): PredicateResult => ({
    predicate: { type: "noToolErrors", role },
    passed,
    reason: "",
  });
  /**
   * One turn that asks for `read`, gets it, and answers "done". A negative case
   * asks for no call at all. After a tool error, the same call works.
   */
  function verdictOf({
    negative = false,
    silent = false,
    toolError = false,
    incomplete = false,
    ...input
  }: Partial<EvalIterationVerdictInput> & {
    negative?: boolean;
    silent?: boolean;
    toolError?: boolean;
    incomplete?: boolean;
  }) {
    const read = { toolName: "read", arguments: {} };
    const calls = toolError ? ["call-1", "call-2"] : ["call-1"];
    const trace = {
      messages: [
        {
          role: "assistant" as const,
          content: "done",
          providerOptions: { mcpjam: { webLedgerIncomplete: incomplete } },
        },
      ],
      spans: toolError
        ? [
            {
              id: "span-1",
              name: "read",
              category: "tool" as const,
              startMs: 0,
              endMs: 1,
              status: "error" as const,
              toolCallId: "call-1",
            },
          ]
        : [],
    };
    return buildEvalIterationVerdict({
      promptTurns: [
        {
          id: "turn-1",
          prompt: "read it",
          expectedToolCalls: negative ? [] : [read],
        },
      ],
      toolsCalledByPrompt: [
        silent ? [] : calls.map((toolCallId) => ({ ...read, toolCallId })),
      ],
      isNegativeTest: negative,
      // A retry that works is not an extra call.
      matchOptions: { maxExtraToolCalls: 0 },
      turnCheckResults: [],
      effectivePredicates: undefined,
      trace,
      usage: undefined,
      renderObservations: undefined,
      iterationError: undefined,
      failOnToolError: false,
      pinnedToolErrors: [],
      scriptedCheckFailures: [],
      ...input,
    });
  }

  it.each([true, false])(
    "fails only the checks that read tool calls when their record is incomplete (%s)",
    (incomplete) => {
      const results = verdictOf({
        effectivePredicates: [
          { type: "toolCalledAtLeastOnce", toolName: "read" },
          { type: "responseContains", needle: "done" },
        ],
        incomplete,
      }).predicateResults;
      expect(
        results.map(({ predicate, passed, status }) => [
          predicate.type,
          passed,
          status === "error",
        ]),
      ).toEqual([
        ["toolCalledAtLeastOnce", !incomplete, incomplete],
        ["responseContains", true, false],
      ]);
    },
  );

  it("passes only when no gate has a reason to fail it", async () => {
    const report = await checkProperty(
      (draw) => {
        const negative = draw.choice(1) === 1;
        const failOnToolError = draw.choice(1) === 1;
        const silent = draw.choice(1) === 1;
        const toolError = draw.choice(1) === 1;
        const pinnedError = draw.choice(1) === 1;
        const iterationError = draw.pick([undefined, "", "  ", "Stream ended"]);
        const checks = draw.pick([
          [],
          [check("gating", true), check("advisory", false)],
          [check("gating", false)],
        ]);
        const widgetFailed = draw.choice(1) === 1;
        const activity = draw.pick([
          undefined,
          { status: "active" },
          { status: "exempt", reason: "negative_test" },
          { status: "no_agent_activity", detail: "nothing ran" },
        ] as const);
        const incomplete = draw.choice(1) === 1;
        const reasons = {
          "wrong calls": negative !== silent,
          "tool error": failOnToolError && toolError,
          "pinned tool error": failOnToolError && pinnedError,
          "turn did not finish": iterationError === "Stream ended",
          "failed check": checks.length === 1,
          "widget check": widgetFailed,
          "call record incomplete": incomplete,
          "nothing ran": activity?.status === "no_agent_activity",
        };
        const held = Object.entries(reasons).filter(([, failed]) => failed);
        draw.note(
          `${negative ? "negative: " : ""}${held.map(([name]) => name).join() || "nothing wrong"}`,
        );
        const verdict = verdictOf({
          negative,
          silent,
          toolError,
          incomplete,
          iterationError,
          failOnToolError,
          turnCheckResults: checks,
          pinnedToolErrors: pinnedError
            ? [{ toolName: "read", message: "down", kind: "protocol-error" }]
            : [],
          scriptedCheckFailures: widgetFailed
            ? [{ toolName: "read", reason: "no button" }]
            : [],
          agentActivity: activity,
        });
        if (verdict.passed !== (held.length === 0)) return "every gate counts";
        const alone = held.length === 1 ? held[0]![0] : `${held.length}`;
        draw.saw(`${alone}, ${negative ? "negative" : "positive"}`);
        if (verdict.evaluation.passed !== (negative === silent && !incomplete))
          return "no other gate rewrites what the matcher said";
      },
      { everyCase: true, maxCases: 7_000 },
    );
    // Each reason was also the only one, so none hides behind another.
    for (const alone of [
      ...["0", "wrong calls", "tool error", "pinned tool error"],
      ...["turn did not finish", "failed check", "widget check", "nothing ran"],
      "call record incomplete",
    ]) {
      expect(report.saw[`${alone}, positive`], alone).toBeGreaterThan(0);
      expect(report.saw[`${alone}, negative`], alone).toBeGreaterThan(0);
    }
  });
});

describe("usage totals", () => {
  const EMPTY = {
    inputTokens: undefined,
    outputTokens: undefined,
    totalTokens: undefined,
  };

  it("add up, and stay absent for a breakdown nobody reported", async () => {
    const report = await checkProperty(
      (draw) => {
        const count = () => draw.pick([undefined, 0, 3]);
        const turns = draw.list(3, () =>
          draw.choice(5) === 5
            ? draw.pick([null, undefined])
            : {
                inputTokens: count(),
                outputTokens: count(),
                totalTokens: count(),
                reasoningTokens: count(),
                cachedInputTokens: count(),
              },
        );
        draw.note(JSON.stringify(turns));
        draw.saw(turns.length ? "nonempty" : "empty");
        const total: UsageTotals = {};
        for (const turn of turns) addUsageTotals(total, turn);
        for (const key of [
          ...(["inputTokens", "outputTokens", "totalTokens"] as const),
          ...(["reasoningTokens", "cachedInputTokens"] as const),
        ]) {
          const reported = turns.flatMap((turn) => turn?.[key] ?? []);
          const sum = reported.reduce((a, b) => a + b, 0);
          const breakdown =
            key === "reasoningTokens" || key === "cachedInputTokens";
          if (turns.length && breakdown && !reported.length)
            draw.saw("absent breakdown");
          if (breakdown && reported.length && sum === 0)
            draw.saw("zero breakdown");
          if (key === "totalTokens" && sum > 0) draw.saw("positive total");
          const right =
            turns.length === 0 || (breakdown && reported.length === 0)
              ? undefined
              : sum;
          if (total[key] !== right) return `${key} adds up`;
          if (breakdown && key in total !== (right !== undefined))
            return `${key} is left out, not left blank`;
        }
        if (!isDeepStrictEqual(copyUsageTotals(total), { ...EMPTY, ...total }))
          return "a copy is equal";
      },
      { runs: 2_000, seed: 2 },
    );
    for (const label of [
      "empty",
      "nonempty",
      "absent breakdown",
      "zero breakdown",
      "positive total",
    ]) {
      expect(report.saw[label], label).toBeGreaterThan(0);
    }
  });
});
