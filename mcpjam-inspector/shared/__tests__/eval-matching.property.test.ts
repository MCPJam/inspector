import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  appendToolCallsForPrompt,
  mergeToolCallsByPromptIndex,
  resolveCasePredicates,
  resolveCaseSuccessPredicates,
  resolveExtrasCap,
  resolveMatchOptions,
  widgetToolCallsByPromptIndex,
  type CasePredicates,
  type Predicate,
  type ToolCall,
} from "../eval-matching";
import type { RunnerBrowserInteractionStep } from "../eval-trace";

const check = (toolName: string): Predicate => ({
  type: "toolCalledAtLeastOnce",
  toolName,
});
const NO_ERRORS: Predicate = { type: "noToolErrors" };

describe("which checks a case runs", () => {
  it("the first of run, case, old case and suite that speaks decides", async () => {
    await checkProperty(
      (draw) => {
        const runOverride = draw.pick([undefined, [], [check("run")]]);
        const mode = draw.pick([
          undefined,
          "inherit",
          "replace",
          "extend",
        ] as const);
        // The case may add back the very check it turned off for the suite.
        const list = draw.pick([[], [check("case")], [NO_ERRORS]]);
        const envelope: CasePredicates | undefined = mode && { mode, list };
        const legacyCase = draw.pick([undefined, [], [check("old case")]]);
        const suiteDefaults = draw.pick([
          undefined,
          [],
          [NO_ERRORS],
          [NO_ERRORS, check("suite")],
        ]);
        const turnedOff = draw.pick([undefined, [], ["response.errors"]]);
        const args = {
          runOverride,
          envelope,
          legacyCase,
          suiteDefaults,
          suppressedSuiteStandardCheckIds: turnedOff,
        };
        draw.note(JSON.stringify(args));

        const suite = (suiteDefaults ?? []).filter(
          (rule) => !turnedOff?.length || rule !== NO_ERRORS,
        );
        const caseChecks = {
          replace: list,
          extend: [...suite, ...list],
          inherit: suite,
        };
        const withoutRun = mode
          ? caseChecks[mode]
          : legacyCase?.length
            ? legacyCase
            : suite;
        const got = resolveCaseSuccessPredicates(args);
        if (!isDeepStrictEqual(got ?? [], runOverride ?? withoutRun))
          return "wrong checks";
        // No checks at all reads as no gate, unless this run asked for none.
        if (got?.length === 0 && !runOverride) return "an empty gate";

        const shown = resolveCasePredicates(suiteDefaults, envelope, turnedOff);
        const expected = mode ? caseChecks[mode] : suite;
        if (!isDeepStrictEqual(shown, expected.length ? expected : undefined))
          return "the editor shows other checks than the run uses";
      },
      { everyCase: true, maxCases: 1296 },
    );
  });
});

describe("how many extra calls are allowed", () => {
  it("is the same limit wherever it is worked out", async () => {
    await checkProperty(
      (draw) => {
        const options = {
          maxExtraToolCalls: draw.pick([undefined, null, 0, 2]),
          allowExtraToolCalls: draw.pick([undefined, true, false]),
        };
        const cap = resolveExtrasCap(options);
        draw.note(`${JSON.stringify(options)} -> ${cap}`);
        if (cap !== resolveMatchOptions(options).maxExtraToolCalls)
          return "two answers for one setting";
      },
      { everyCase: true, maxCases: 12 },
    );
  });

  it("a number wins over the old switch, and the old switch off means none", () => {
    const both = { maxExtraToolCalls: 2, allowExtraToolCalls: false };
    expect(resolveExtrasCap(both)).toBe(2);
    expect(resolveExtrasCap({ ...both, maxExtraToolCalls: null })).toBeNull();
    expect(resolveExtrasCap({ allowExtraToolCalls: false })).toBe(0);
    expect(resolveExtrasCap(undefined)).toBeNull();
    expect(resolveExtrasCap(null)).toBeNull();
  });
});

describe("tool calls by turn", () => {
  it("every call lands once, in its own turn, in the order its source made it", async () => {
    const report = await checkProperty(
      (draw) => {
        const model: ToolCall[][] = [];
        const steps: RunnerBrowserInteractionStep[] = [];
        const turns = Array.from({ length: 4 }, () => ({
          agent: new Array<ToolCall>(),
          app: new Array<ToolCall>(),
        }));
        let count = 0;
        for (let left = draw.choice(8); left > 0; left--) {
          const promptIndex = draw.choice(3);
          const names = draw.list(2, () => `${count++}`);
          if (draw.choice(1) === 0) {
            // A follow-up reuses the turn it belongs to; -1 is outside any turn.
            const calls = names.map((name) => ({
              toolName: `agent-${name}`,
              arguments: { x: 1 },
            }));
            const outside = draw.choice(5) === 5;
            appendToolCallsForPrompt(model, outside ? -1 : promptIndex, calls);
            if (!outside) turns[promptIndex]?.agent.push(...calls);
            continue;
          }
          const args = draw.pick([{ x: 1 }, "oops", null, ["x"]]);
          const kept =
            args && typeof args === "object" && "x" in args ? args : {};
          const recorded = draw.choice(4) < 4;
          steps.push({
            toolCallId: "tc",
            stepIndex: 0,
            promptIndex,
            action: "left_click",
            elapsedMs: 1,
            ts: 0,
            ...(recorded && {
              widgetToolCalls: names.map((name) => ({
                name: `app-${name}`,
                args,
                ok: true,
                elapsedMs: 1,
              })),
            }),
          });
          if (recorded) {
            turns[promptIndex]?.app.push(
              ...names.map((name) => ({
                toolName: `app-${name}`,
                arguments: kept,
              })),
            );
          }
        }
        draw.note(JSON.stringify({ model, steps }));
        const before = JSON.stringify(model);
        const merged = mergeToolCallsByPromptIndex(
          model,
          widgetToolCallsByPromptIndex(steps),
        );
        if (Object.keys(model).some((key) => Number(key) < 0))
          return "kept a call from outside any turn";
        if (JSON.stringify(model) !== before)
          return "changed the agent's own calls";
        // How the agent's calls and the app's interleave is not a rule yet.
        const from = (calls: ToolCall[] | undefined, source: string) =>
          (calls ?? []).filter((call) => call.toolName.startsWith(source));
        const got = turns.map((_, turn) => ({
          agent: from(merged[turn], "agent-"),
          app: from(merged[turn], "app-"),
        }));
        if (!isDeepStrictEqual(got, turns))
          return "a call is in the wrong turn";
        if (merged.length > turns.length) return "a turn nobody asked for";
        if (turns.some((turn) => turn.agent.length && turn.app.length))
          draw.saw("both in one turn");
      },
      { runs: 3000, seed: 122 },
    );
    expect(report.saw["both in one turn"]).toBeGreaterThan(200);
  });
});
