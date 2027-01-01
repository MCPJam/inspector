import { describe, expect, it } from "vitest";
import type { TestStep } from "@/shared/steps";
import {
  addAfterRun,
  addAnything,
  addAssertionAt,
  chooseNoTool,
  chooseTools,
  setCaseKind,
  type CaseStepsDraft,
} from "../case-steps/case-step-edits";
import { moveAssertionTo } from "../case-steps/case-steps-model";
import { check, prompt, toolAssert } from "./case-steps-fixtures";

const sketch: TestStep[] = [
  { id: "p1", kind: "prompt", prompt: "Sketch a tiny flow" },
  {
    id: "a1",
    kind: "assert",
    assertion: {
      type: "toolCalledWith",
      toolName: "read_me",
      args: { args: {} },
    },
  },
];

const draft = (over: Partial<CaseStepsDraft> = {}): CaseStepsDraft => ({
  title: "Sketch",
  runs: 1,
  steps: sketch,
  expectedOutput: "",
  toolsChoice: "tools",
  stashedTools: [],
  ...over,
});

const ids = (steps: TestStep[]) => steps.map((step) => step.id);

const hasToolCalledWith = (steps: TestStep[]) =>
  steps.some(
    (step) =>
      step.kind === "assert" &&
      "type" in step.assertion &&
      step.assertion.type === "toolCalledWith",
  );

describe("No tools and back", () => {
  it("puts a tool check that led the case back first", () => {
    const steps = [toolAssert("t0", "get_me"), prompt("p1")];
    const parked = chooseNoTool(draft({ steps }));
    expect(ids(parked.steps)).toEqual(["p1"]);
    expect(ids(chooseTools(parked).steps)).toEqual(["t0", "p1"]);
  });

  it("keeps a tool check under its own step when a check before it moved", () => {
    const steps = [
      prompt("p1"),
      check("n1"),
      toolAssert("t1", "get_me"),
      prompt("p2"),
    ];
    const parked = chooseNoTool(draft({ steps }));
    const moved = {
      ...parked,
      steps: moveAssertionTo(parked.steps, "n1", "p2"),
    };
    expect(ids(moved.steps)).toEqual(["p1", "p2", "n1"]);
    expect(ids(chooseTools(moved).steps)).toEqual(["p1", "t1", "p2", "n1"]);
  });

  it("on an empty case adds only the first, empty prompt", () => {
    const parked = chooseNoTool(draft({ steps: [] }));
    expect(parked.steps).toMatchObject([{ kind: "prompt", prompt: "" }]);
    expect(chooseTools(parked).steps).toEqual(parked.steps);
  });

  it("a plain stashed tool still comes back through the first turn", () => {
    const negative = draft({
      steps: [sketch[0]],
      toolsChoice: "noTool",
      stashedTools: [{ id: "t1", toolName: "read_me", arguments: {} }],
    });
    expect(ids(chooseTools(negative).steps)).toEqual(["p1", "t1"]);
  });

  it("setCaseKind reads stored match options it does not know", () => {
    const stored = { toolCallOrder: "sideways" } as never;
    expect(() =>
      setCaseKind(draft({ matchOptions: stored }), "regression", undefined),
    ).not.toThrow();
  });
});

describe("adding", () => {
  it("a tool assertion on a No tools case turns tools back on", () => {
    const noTool = chooseNoTool(draft());
    const result = addAssertionAt(
      "p1",
      { kind: "check", predicateKind: "toolCalledWith" },
      "",
    )!;
    const next = result.edit(noTool);
    expect(next.toolsChoice).toBe("tools");
    expect(hasToolCalledWith(next.steps)).toBe(true);
  });

  it("the No tools route opens the route row", () => {
    const result = addAfterRun(
      { kind: "route-check", routeKind: "noTools" },
      undefined,
      0,
    )!;
    expect(result.openKey).toBe("route");
    expect(result.edit(draft()).toolsChoice).toBe("noTool");
  });

  it("the rail appends a step and routes whole-run kinds to After-run", () => {
    const context = {
      lastActionId: "p1",
      suiteServers: ["excalidraw"],
      viewTool: "",
      suiteDefaultMatchOptions: undefined,
      nextCaseIndex: 0,
    };
    const step = addAnything({ kind: "step", stepKind: "toolCall" }, context)!;
    const withStep = step.edit(draft());
    expect(withStep.steps.at(-1)).toMatchObject({
      kind: "toolCall",
      serverName: "excalidraw",
    });
    expect(step.openKey).toBe(`action:${withStep.steps.at(-1)!.id}`);

    const budget = addAnything(
      { kind: "check", predicateKind: "tokenBudgetUnder" },
      context,
    )!;
    expect(budget.edit(draft()).predicates?.list).toHaveLength(1);
    expect(budget.openKey).toBe("case:0");
  });
});
