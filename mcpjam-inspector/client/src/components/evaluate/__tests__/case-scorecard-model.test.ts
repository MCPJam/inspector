import { describe, expect, it } from "vitest";
import {
  PREDICATE_STAGE,
  STANDARD_CHECKS,
  STANDARD_CHECK_NAME_BY_KIND,
  USER_VALUE_STAGES,
} from "@mcpjam/sdk/contract";
import {
  blankPredicate,
  formatCriterion,
  PREDICATE_KIND_LABELS,
  type PredicateKind,
} from "@/shared/predicate-kinds";
import { hostedCriterionId } from "@/shared/hosted-criterion-id";
import {
  resolveCasePredicates,
  type CasePredicates,
} from "@/shared/eval-matching";
import type { Predicate } from "@/shared/eval-matching";
import { WIDGET_ASSERTION_LABELS, type TestStep } from "@/shared/steps";
import {
  LIBRARY_OPT_IN_KINDS,
  scorerLibraryCategories,
} from "@/components/evals/suite-scorer-table-model";
import { RUNNER_CHECK_EXPECTED } from "@/components/evals/runner-checks";
import {
  appendCaseScorer,
  buildCaseScorecard,
  caseLibraryKinds,
  deriveRubricSource,
  expectationOf,
  removeCaseScorer,
  ROUTE_OWNED_KINDS,
  purposeOf,
  RUBRIC_SOURCE_HINT,
  scorerRowLabel,
  spineLibraryKinds,
  stepScope,
  updateCaseScorer,
  withCaseJudgeSkipped,
  withRunnerChecks,
  type CaseScorecardInput,
} from "../case-scorecard/case-scorecard-model";

const prompt = (id: string, text: string): TestStep =>
  ({ id, kind: "prompt", prompt: text }) as TestStep;
const assert = (id: string, assertion: Predicate): TestStep =>
  ({ id, kind: "assert", assertion }) as TestStep;

const base: CaseScorecardInput = {
  steps: [prompt("p1", "Which account am I signed in as?")],
  toolsChoice: "unset",
};

function allRows(input: CaseScorecardInput) {
  return allRowsOf(buildCaseScorecard(input));
}

function allRowsOf(card: ReturnType<typeof buildCaseScorecard>) {
  return card.groups.flatMap((group) => group.rows);
}

describe("buildCaseScorecard — shape", () => {
  it("lists stages in chain order and omits the ones with nothing on them", () => {
    // Connection and Discovery carry their built-in runner check on every
    // case. Tool call does not apply to this one — nothing expects a call —
    // so it has no row and no group.
    //
    // `noToolErrors` files at RESPONSE under analyzer 11, not at user value:
    // a tool error is evidence about the answer coming back, and filing it in
    // both places counted one defect twice. Gating it there is what makes
    // Response apply, so Response gets its runner check too.
    const card = buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "hi"),
        assert("a1", { type: "noToolErrors" } as Predicate),
      ],
    });
    expect(card.groups.map((group) => group.stage)).toEqual([
      "connection",
      "discovery",
      "selection",
      "response",
      "userValue",
    ]);
    const order = card.groups.map((group) => USER_VALUE_STAGES.indexOf(group.stage));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("puts the route first under Selection and the judge last under User value", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "hi"),
        assert("a1", { type: "toolCalledAtLeastOnce", toolName: "get_me" } as Predicate),
      ],
    });
    const selection = card.groups.find((group) => group.stage === "selection");
    expect(selection?.rows[0]).toBe(card.route);
    const userValue = card.groups.find((group) => group.stage === "userValue");
    expect(userValue?.rows.at(-1)).toBe(card.judge);
  });

  it("files a kind this build does not know at User value rather than throwing", () => {
    // A backend that ships a predicate first must not blank the page.
    const rows = allRows({
      ...base,
      predicates: {
        mode: "extend",
        list: [{ type: "somethingNewer" } as unknown as Predicate],
      },
    });
    const row = rows.find((r) => r.provenance === "case");
    expect(row?.stage).toBe("userValue");
    expect(row?.label).toBe("somethingNewer");
  });
});

describe("buildCaseScorecard — typed expected tool arguments", () => {
  const expectedArguments = {
    enabled: false,
    missing: null,
    count: 0,
    label: "0",
    values: [false, null, 12, "twelve"],
  };

  it("retains toolCalledWith args on a case predicate as structured values", () => {
    const row = allRows({
      ...base,
      predicates: {
        mode: "extend",
        list: [
          {
            type: "toolCalledWith",
            toolName: "lookup",
            args: { args: expectedArguments },
          } as Predicate,
        ],
      },
    }).find((candidate) => candidate.predicate?.type === "toolCalledWith");

    expect(row?.expectedToolArguments).toEqual([
      { toolName: "lookup", arguments: expectedArguments },
    ]);
  });

  it("retains advisory step predicate args as structured values", () => {
    const row = allRows({
      ...base,
      steps: [
        prompt("p1", "look up the record"),
        assert("a1", {
          type: "toolCalledWith",
          toolName: "lookup",
          args: { args: expectedArguments },
          role: "advisory",
          severity: "warn",
        } as Predicate),
      ],
    }).find((candidate) => candidate.key === "step:a1");

    expect(row?.expectedToolArguments).toEqual([
      { toolName: "lookup", arguments: expectedArguments },
    ]);
  });

  it("does not expose args on toolCalledWith assertions that ignore arguments", () => {
    const ignoredPredicate = {
      type: "toolCalledWith",
      toolName: "lookup",
      args: { args: expectedArguments, argumentMatching: "ignore" },
      role: "advisory",
      severity: "warn",
    } as Predicate;
    const rows = allRows({
      ...base,
      predicates: { mode: "extend", list: [ignoredPredicate] },
      steps: [
        prompt("p1", "look up the record"),
        assert("a1", ignoredPredicate),
      ],
    });
    const caseRow = rows.find(
      (candidate) => candidate.predicate === ignoredPredicate,
    );
    const stepRow = rows.find((candidate) => candidate.key === "step:a1");

    expect({
      case: caseRow?.expectedToolArguments,
      step: stepRow?.expectedToolArguments,
    }).toEqual({ case: undefined, step: undefined });
    expect(caseRow?.predicate).toEqual(ignoredPredicate);
    expect(stepRow?.predicate).toEqual(ignoredPredicate);
  });
});

describe("buildCaseScorecard — built-in runner checks", () => {
  const builtins = (input: CaseScorecardInput) =>
    allRows(input).filter((row) => row.provenance === "builtin");
  const toolAssert = assert("t1", {
    type: "toolCalledWith",
    toolName: "get_me",
    args: { args: {} },
  } as Predicate);

  it("titles each one from the SDK catalog and joins it to its stage", () => {
    const rows = builtins({
      ...base,
      steps: [prompt("p1", "who am I?"), toolAssert],
      toolsChoice: "tools",
    });
    expect(rows.map((row) => row.stage)).toEqual([
      "connection",
      "discovery",
      "call",
      "response",
    ]);
    for (const row of rows) {
      const check = STANDARD_CHECKS.find(
        (entry) => entry.kind === "runner" && entry.stage === row.stage,
      );
      expect(row.label).toBe(check?.name);
      expect(row.join).toEqual({ kind: "stage", stage: row.stage });
    }
  });

  it("is locked: not editable, no authorable role, never a gate", () => {
    for (const row of builtins(base)) {
      expect(row.editable).toBe(false);
      expect(row.roleLock).toBe("builtin");
      expect(row.predicate).toBeUndefined();
      // Advisory only so no tally counts it as a gate; it renders no role.
      expect(row.role).toBe("advisory");
    }
  });

  it("leads its stage, ahead of anything authored there", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "hi"),
        assert("a1", { type: "noToolErrors" } as Predicate),
      ],
    });
    const response = card.groups.find((group) => group.stage === "response");
    expect(response?.rows.map((row) => row.provenance)).toEqual([
      "builtin",
      "step",
    ]);
  });

  it("adds call and response only when the case gives the runner a call to measure", () => {
    const stagesOf = (input: CaseScorecardInput) =>
      builtins(input).map((row) => row.stage);
    // Nothing expects a call.
    expect(stagesOf(base)).toEqual(["connection", "discovery"]);
    // A route expects one.
    expect(
      stagesOf({
        ...base,
        steps: [prompt("p1", "hi"), toolAssert],
        toolsChoice: "tools",
      }),
    ).toEqual(["connection", "discovery", "call", "response"]);
    // A negative case exercises the call: proving none happened is the point.
    expect(stagesOf({ ...base, toolsChoice: "noTool" })).toEqual([
      "connection",
      "discovery",
      "call",
      "response",
    ]);
    // A pinned call is a call.
    expect(
      stagesOf({
        ...base,
        steps: [
          {
            id: "c1",
            kind: "toolCall",
            serverName: "s",
            toolName: "get_me",
            arguments: {},
          } as TestStep,
        ],
      }),
    ).toEqual(["connection", "discovery", "call", "response"]);
    // A gating response check applies Response alone.
    expect(
      stagesOf({
        ...base,
        predicates: { mode: "extend", list: [{ type: "noToolErrors" }] },
      }),
    ).toEqual(["connection", "discovery", "response"]);
    // An advisory one does not: the analyzer only reads gating rows there.
    expect(
      stagesOf({
        ...base,
        predicates: {
          mode: "extend",
          list: [{ type: "noToolErrors", role: "advisory" } as Predicate],
        },
      }),
    ).toEqual(["connection", "discovery"]);
  });

  it("expects what the stage analysis decides, never a rule", () => {
    const [connection] = builtins(base);
    expect(expectationOf(connection!)).toBe(RUNNER_CHECK_EXPECTED.connection);
  });
});

describe("buildCaseScorecard — the route's arguments", () => {
  const routed = (matchOptions?: CaseScorecardInput["matchOptions"]) =>
    buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "who am I?"),
        assert("t1", {
          type: "toolCalledWith",
          toolName: "get_me",
          args: { args: { id: 7 } },
        } as Predicate),
      ],
      toolsChoice: "tools",
      ...(matchOptions ? { matchOptions } : {}),
    });

  it("grades them at Tool call, beside the runner check, joined to their own scorer", () => {
    const card = routed();
    const call = card.groups.find((group) => group.stage === "call");
    expect(call?.rows.map((row) => row.key)).toEqual([
      "builtin:call",
      "route:arguments",
    ]);
    const row = call!.rows[1]!;
    expect(row).toMatchObject({
      label: "Arguments match",
      provenance: "route",
      role: "required",
      roleLock: "route",
      editable: false,
      join: { kind: "toolArguments", scorerId: "toolCalls:arguments" },
    });
    // Not the route question: it carries no route to render.
    expect(row.route).toBeUndefined();
    expect(expectationOf(row)).toBe(
      "Call get_me with the expected arguments (partial matching)",
    );
    // The route row stays at Selection, joined as before.
    expect(card.route.join).toEqual({
      kind: "toolMatch",
      scorerId: "toolCalls:match",
    });
  });

  it("names the case's own matching mode", () => {
    const row = allRowsOf(routed({ argumentMatching: "exact" })).find(
      (r) => r.key === "route:arguments",
    );
    expect(expectationOf(row!)).toBe(
      "Call get_me with the expected arguments (exact matching)",
    );
  });

  it("retains route arguments as typed values for rich Expected rendering", () => {
    const expectedArguments = {
      enabled: false,
      missing: null,
      count: 0,
      label: "0",
      values: [false, null, 12, "twelve"],
    };
    const row = allRowsOf(
      buildCaseScorecard({
        ...base,
        steps: [
          prompt("p1", "who am I?"),
          assert("t1", {
            type: "toolCalledWith",
            toolName: "get_me",
            args: { args: expectedArguments },
          } as Predicate),
        ],
        toolsChoice: "tools",
      }),
    ).find((candidate) => candidate.key === "route:arguments");

    expect(row?.expectedToolArguments).toEqual([
      { toolName: "get_me", arguments: expectedArguments },
    ]);
    expect(expectationOf(row!)).toBe(
      "Call get_me with the expected arguments (partial matching)",
    );
  });

  it("is absent where no arguments are compared, or no route is asserted", () => {
    expect(
      allRowsOf(routed({ argumentMatching: "ignore" })).map((r) => r.key),
    ).not.toContain("route:arguments");
    for (const toolsChoice of ["noTool", "checks", "unset"] as const) {
      expect(
        allRows({ ...base, toolsChoice }).map((r) => r.key),
        toolsChoice,
      ).not.toContain("route:arguments");
    }
  });
});

describe("withRunnerChecks", () => {
  it("adds the runner check a run's chain names, in chain order, once", () => {
    const card = buildCaseScorecard(base);
    const groups = withRunnerChecks(card.groups, [...USER_VALUE_STAGES]);
    expect(groups.map((group) => group.stage)).toEqual([...USER_VALUE_STAGES]);
    const call = groups.find((group) => group.stage === "call");
    expect(call?.rows.map((row) => row.key)).toEqual(["builtin:call"]);
    // Stages that already carry one are left alone, not doubled.
    const connection = groups.find((group) => group.stage === "connection");
    expect(
      connection?.rows.filter((row) => row.provenance === "builtin"),
    ).toHaveLength(1);
    // Selection and user value have no runner check to add.
    const selection = groups.find((group) => group.stage === "selection");
    expect(selection?.rows.map((row) => row.provenance)).toEqual(["route"]);
  });

  it("changes nothing without a chain", () => {
    const card = buildCaseScorecard(base);
    expect(withRunnerChecks(card.groups, [])).toEqual(card.groups);
  });
});

describe("buildCaseScorecard — provenance", () => {
  const input: CaseScorecardInput = {
    steps: [
      prompt("p1", "hi"),
      assert("a1", { type: "noToolErrors" } as Predicate),
    ],
    toolsChoice: "unset",
    predicates: {
      mode: "extend",
      list: [{ type: "finalAssistantMessageNonEmpty" } as Predicate],
    },
    suiteDefaultPredicates: [
      { type: "tokenBudgetUnder", tokens: 4000 } as Predicate,
    ],
  };

  it("separates what the step wrote, what the case wrote and what the suite wrote", () => {
    const rows = allRows(input);
    expect(
      rows
        .filter((row) => row.predicate)
        .map((row) => [row.provenance, row.label]),
    ).toEqual([
      ["step", "No tool errors so far"],
      ["case", "Catch an empty answer"],
      ["suite", "Track increases in token usage"],
    ]);
  });

  it("renders exactly the predicates the runner will evaluate", () => {
    // The rows are a claim about grading, so they have to agree with the real
    // resolver rather than with a second copy of its rules.
    for (const mode of ["inherit", "extend", "replace"] as const) {
      const card = buildCaseScorecard({
        ...input,
        predicates: { mode, list: input.predicates!.list },
      });
      const rendered = card.groups
        .flatMap((group) => group.rows)
        .filter((row) => row.provenance === "case" || row.provenance === "suite")
        .map((row) => row.predicate);
      const resolved = resolveCasePredicates(input.suiteDefaultPredicates, {
        mode,
        list: input.predicates!.list,
      });
      expect(new Set(rendered)).toEqual(new Set(resolved ?? []));
    }
  });

  it("says how many suite scorers a replace envelope is not running", () => {
    const card = buildCaseScorecard({
      ...input,
      predicates: { mode: "replace", list: input.predicates!.list },
    });
    expect(card.hiddenSuiteCount).toBe(1);
    expect(
      card.groups.flatMap((g) => g.rows).some((r) => r.provenance === "suite"),
    ).toBe(false);
  });

  it("cannot claim suite-vs-case provenance for a frozen trial", () => {
    const card = buildCaseScorecard({
      ...input,
      snapshotPredicates: [
        { type: "finalAssistantMessageNonEmpty" } as Predicate,
        { type: "tokenBudgetUnder", tokens: 4000 } as Predicate,
      ],
    });
    const rows = card.groups.flatMap((g) => g.rows).filter((r) => r.predicate);
    expect(rows.map((r) => r.provenance)).toEqual([
      "step",
      "snapshot",
      "snapshot",
    ]);
    expect(rows.every((r) => (r.provenance === "snapshot" ? !r.editable : true))).toBe(
      true,
    );
  });

  it("never offers to edit or role an inherited scorer", () => {
    const suite = allRows(input).find((row) => row.provenance === "suite");
    expect(suite?.editable).toBe(false);
    expect(suite?.roleLock).toBe("inherited");
  });
});

describe("buildCaseScorecard — roles", () => {
  it("reads the authored role off the predicate", () => {
    const rows = allRows({
      ...base,
      predicates: {
        mode: "extend",
        list: [
          { type: "noToolErrors" } as Predicate,
          { type: "noToolErrors", role: "advisory", severity: "warn" } as Predicate,
          { type: "noToolErrors", role: "advisory" } as Predicate,
        ],
      },
    });
    // The middle and last rows differ only by `severity`, which no longer
    // names a tier: both read Advisory.
    expect(rows.filter((r) => r.provenance === "case").map((r) => r.role)).toEqual([
      "required",
      "advisory",
      "advisory",
    ]);
  });

  it("keeps the route required, because an advisory route is not a route", () => {
    // `deriveExpectedToolCalls` skips an advisory `toolCalledWith`, so it never
    // becomes a matcher expectation. Showing an Advisory control here would
    // offer a setting that silently un-routes the case.
    const card = buildCaseScorecard({
      ...base,
      toolsChoice: "tools",
      steps: [
        prompt("p1", "hi"),
        assert("a1", { type: "toolCalledWith", toolName: "get_me", args: { args: {} } } as Predicate),
      ],
    });
    expect(card.route.role).toBe("required");
    expect(card.route.roleLock).toBe("route");
  });

  it("files an advisory toolCalledWith as a step scorer, not the route", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "hi"),
        assert("a1", {
          type: "toolCalledWith",
          toolName: "get_me",
          args: { args: {} },
          role: "advisory",
          severity: "warn",
        } as Predicate),
      ],
    });
    expect(card.route.route?.kind).toBe("checks");
    const step = card.groups
      .flatMap((g) => g.rows)
      .find((row) => row.provenance === "step");
    expect(step?.role).toBe("advisory");
    expect(step?.stage).toBe(PREDICATE_STAGE.toolCalledWith);
  });

  it("gives a widget assertion a required role it cannot author, because it has no policy field", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [
        prompt("p1", "hi"),
        assert("a1", { kind: "widgetRendered" } as never),
      ],
    });
    const row = card.groups.flatMap((g) => g.rows).find((r) => r.widgetAssertion);
    expect(row?.role).toBe("required");
    expect(row?.roleLock).toBe("widget");
  });
});

describe("buildCaseScorecard — the route question", () => {
  it("asks the question, and blocks the save, when the case asserts nothing", () => {
    const card = buildCaseScorecard(base);
    expect(card.route.route?.kind).toBe("unset");
    expect(card.route.label).toBe("Which tool should handle it?");
    expect(card.unsetBlockReason).toBeTruthy();
  });

  it("calls a checks-only case positive, with no route", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [prompt("p1", "hi"), assert("a1", { type: "noToolErrors" } as Predicate)],
    });
    expect(card.route.route?.kind).toBe("checks");
    expect(card.route.label).toBe("Any route — graded by the evaluators below");
    expect(card.route.role).toBe("advisory");
    expect(card.unsetBlockReason).toBeNull();
  });

  it("names the tools, and reads the match mode off the resolved options", () => {
    const steps = [
      prompt("p1", "hi"),
      assert("a1", { type: "toolCalledWith", toolName: "get_me", args: { args: {} } } as Predicate),
      assert("a2", { type: "toolCalledWith", toolName: "list_orgs", args: { args: {} } } as Predicate),
    ];
    expect(
      buildCaseScorecard({ ...base, steps, toolsChoice: "tools" }).route.label,
    ).toBe("Reach get_me, list_orgs");
    expect(
      buildCaseScorecard({
        ...base,
        steps,
        toolsChoice: "tools",
        kind: "regression",
      }).route.label,
    ).toBe("Exact route: get_me → list_orgs");
  });

  it("warns when a negative case still carries a check that needs a tool", () => {
    const card = buildCaseScorecard({
      ...base,
      toolsChoice: "noTool",
      suiteDefaultPredicates: [
        { type: "toolCalledAtLeastOnce", toolName: "get_me" } as Predicate,
      ],
    });
    expect(card.route.route?.kind).toBe("noTool");
    expect(card.negativeContradiction).toBe(true);
  });

  it.each([
    { type: "toolCalledWith", toolName: "get_me", args: { args: {} } },
    { type: "toolCalledAtLeastOnce", toolName: "get_me" },
    { type: "firstToolWas", toolName: "get_me" },
  ])("does not warn on an advisory $type check", (check) => {
    const withCheck = (over: object) =>
      buildCaseScorecard({
        ...base,
        toolsChoice: "noTool",
        suiteDefaultPredicates: [{ ...check, ...over } as Predicate],
      }).negativeContradiction;
    // An advisory check only warns, so it never contradicts a negative case.
    expect(withCheck({ role: "advisory", severity: "warn" })).toBe(false);
    expect(withCheck({ role: "required" })).toBe(true);
    expect(withCheck({})).toBe(true);
  });

  it.each([
    { type: "toolInputMatches", toolName: "create_view" },
    { type: "toolResultMatches" },
  ])("warns on a $type check only when it needs a match", (kind) => {
    const withCheck = (over: object) =>
      buildCaseScorecard({
        ...base,
        toolsChoice: "noTool",
        suiteDefaultPredicates: [
          { ...kind, patterns: ["secret"], ...over } as Predicate,
        ],
      }).negativeContradiction;
    // `min` defaults to 1: a matching call (or result) is required.
    expect(withCheck({})).toBe(true);
    expect(withCheck({ min: 2 })).toBe(true);
    // "None matches" holds on a transcript with no calls at all.
    expect(withCheck({ min: 0, max: 0 })).toBe(false);
    // An advisory check only warns, so it never contradicts.
    expect(withCheck({ role: "advisory", severity: "warn" })).toBe(false);
    expect(withCheck({ role: "required" })).toBe(true);
  });

  it("locks the route on a case with no model turn to route", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [{ id: "t1", kind: "toolCall", toolName: "get_me" } as TestStep],
    });
    expect(card.route.route).toEqual({
      kind: "locked",
      reason: "modelFree",
      tools: [],
    });
    expect(card.route.editable).toBe(false);
    expect(card.unsetBlockReason).toBeNull();
  });

  it("still carries a locked case's tool asserts, so they cannot vanish", () => {
    // They are steps in this case, and `leftoverSteps` does not list a
    // `toolCalledWith` — a locked question that dropped them would remove them
    // from every editor on the surface.
    const card = buildCaseScorecard({
      ...base,
      steps: [
        { id: "t1", kind: "toolCall", toolName: "render" } as TestStep,
        assert("a1", {
          type: "toolCalledWith",
          toolName: "get_me",
          args: { args: {} },
        } as Predicate),
      ],
    });
    const route = card.route.route;
    expect(route?.kind).toBe("locked");
    expect(route?.kind === "locked" && route.tools).toHaveLength(1);
  });

  it("locks the route on a case that does not start with a prompt", () => {
    const card = buildCaseScorecard({
      ...base,
      steps: [
        assert("a1", { type: "noToolErrors" } as Predicate),
        prompt("p1", "hi"),
      ],
    });
    expect(card.route.route).toEqual({
      kind: "locked",
      reason: "pinnedFirst",
      tools: [],
    });
  });
});

describe("buildCaseScorecard — join keys", () => {
  it("keys rows uniquely, even when two checks are identical", () => {
    const rows = allRows({
      ...base,
      predicates: {
        mode: "extend",
        list: [
          { type: "noToolErrors" } as Predicate,
          { type: "noToolErrors" } as Predicate,
        ],
      },
    });
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    // ...but they are ONE hosted criterion, because the server de-dupes
    // definitions by id, so both rows must receive the same result.
    const criteria = rows
      .filter((row) => row.join?.kind === "predicate")
      .map((row) => (row.join as { criterionId: string }).criterionId);
    expect(new Set(criteria).size).toBe(1);
  });

  it("mints the criterion id the server persisted", () => {
    const predicate = { type: "noToolErrors" } as Predicate;
    const rows = allRows({
      ...base,
      predicates: { mode: "extend", list: [predicate] },
    });
    const row = rows.find((r) => r.provenance === "case");
    expect(row?.join).toEqual({
      kind: "predicate",
      criterionId: hostedCriterionId(predicate),
    });
  });

  it("scopes a step's criterion to the turn the runner scoped it to", () => {
    const steps = [
      prompt("p1", "one"),
      assert("a1", { type: "noToolErrors" } as Predicate),
      prompt("p2", "two"),
      assert("a2", { type: "noToolErrors" } as Predicate),
    ];
    const rows = allRows({ ...base, steps });
    const stepRows = rows.filter((row) => row.provenance === "step");
    expect(stepRows.map((row) => row.join)).toEqual([
      {
        kind: "step",
        stepId: "a1",
        criterionId: hostedCriterionId({ type: "noToolErrors" } as Predicate, {
          kind: "turn",
          promptIndex: 0,
        }),
        scope: { kind: "turn", promptIndex: 0 },
      },
      {
        kind: "step",
        stepId: "a2",
        criterionId: hostedCriterionId({ type: "noToolErrors" } as Predicate, {
          kind: "turn",
          promptIndex: 1,
        }),
        scope: { kind: "turn", promptIndex: 1 },
      },
    ]);
    // The step's own position in the flat list, matching the Steps pane —
    // NOT the turn it sits in. Three checks inside turn 1 used to read
    // "Step 1" here while the Steps pane called them 2, 3 and 4.
    expect(stepRows[0]?.stepNumber).toBe(2);
    expect(stepRows[1]?.stepNumber).toBe(4);
    expect(stepScope(steps, "a2")).toEqual({ kind: "turn", promptIndex: 1 });
  });

  it("keeps a row's key stable when a different row is edited", () => {
    const list = [
      { type: "noToolErrors" } as Predicate,
      { type: "finalAssistantMessageNonEmpty" } as Predicate,
    ];
    const before = allRows({ ...base, predicates: { mode: "extend", list } });
    const after = allRows({
      ...base,
      predicates: {
        mode: "extend",
        list: [{ type: "responseContains", needle: "x" } as Predicate, list[1]],
      },
    });
    const key = (rows: typeof before, kind: string) =>
      rows.find((row) => row.predicate?.type === kind)?.key;
    expect(key(before, "finalAssistantMessageNonEmpty")).toBe(
      key(after, "finalAssistantMessageNonEmpty"),
    );
  });

  it("gives the route and the judge the platform scorer ids", () => {
    const card = buildCaseScorecard({ ...base, toolsChoice: "noTool" });
    expect(card.route.join).toEqual({
      kind: "toolMatch",
      scorerId: "toolCalls:match",
    });
    expect(card.judge.join).toEqual({
      kind: "judge",
      slot: "goalCompletion",
      scorerId: "judge:goalCompletion",
    });
  });

  it("gives an unanswered route nothing to join, so it cannot claim a result", () => {
    expect(buildCaseScorecard(base).route.join).toBeUndefined();
    expect(
      buildCaseScorecard({
        ...base,
        steps: [prompt("p1", "hi"), assert("a1", { type: "noToolErrors" } as Predicate)],
      }).route.join,
    ).toBeUndefined();
  });
});

describe("labels", () => {
  it("never shows a wire enum for a kind this build knows", () => {
    for (const kind of Object.keys(PREDICATE_KIND_LABELS)) {
      const predicate = { type: kind } as Predicate;
      expect(scorerRowLabel(predicate, "case")).not.toBe(kind);
      expect(scorerRowLabel(predicate, "step")).not.toBe(kind);
    }
  });

  it("says where a step-authored check runs", () => {
    // A step's `noToolErrors` sees the transcript UP TO that step. Labelling
    // it like the whole-run one would claim it checked the entire trial.
    const predicate = { type: "noToolErrors" } as Predicate;
    expect(scorerRowLabel(predicate, "step")).toBe("No tool errors so far");
  });

  it("titles a standard check by what it evaluates, from the catalog", () => {
    // The rule that implements it is this row's expectation, not its name.
    const predicate = { type: "noToolErrors" } as Predicate;
    expect(scorerRowLabel(predicate, "case")).toBe(
      STANDARD_CHECK_NAME_BY_KIND.noToolErrors,
    );
    expect(scorerRowLabel(predicate, "suite")).toBe("Tool errors (isError)");
  });

  it("titles a check the catalog does not name by its purpose, not its rule", () => {
    // The rule is the row's EXPECTED line; a title that repeated it would put
    // the same words twice on the run page.
    const predicate = {
      type: "responseContains",
      value: "ORD-48213",
    } as Predicate;
    expect(scorerRowLabel(predicate, "case")).toBe(purposeOf(predicate));
    expect(scorerRowLabel(predicate, "case")).toBe("Check what the answer says");
    expect(scorerRowLabel(predicate, "case")).not.toBe(
      formatCriterion({ predicate }),
    );
  });
});

describe("expectationOf", () => {
  const judgeRow = (input: CaseScorecardInput) => {
    const row = allRows(input).find((candidate) => candidate.judge);
    if (!row) throw new Error("no judge row");
    return row;
  };

  it("gives the judge row the case's own expected outcome", () => {
    // The judge was asked to decide THIS sentence; a generic restatement of
    // "the configured rubric" tells a reader nothing they cannot already see.
    const expectedOutput =
      "Server diagnostics reveal connection status and the run completes.";
    expect(expectationOf(judgeRow({ ...base, expectedOutput }))).toBe(
      expectedOutput,
    );
  });

  it("names what the judge graded against when the case authored no outcome", () => {
    // The same sentence the authoring pane shows under the judge row, so the
    // two panes agree on what an empty goal means for THIS case.
    const row = judgeRow(base);
    expect(expectationOf(row)).toBe(
      RUBRIC_SOURCE_HINT[row.judge!.rubricSource],
    );
    expect(expectationOf(row)).not.toContain("configured judge rubric");
    const blank = judgeRow({ ...base, expectedOutput: "   " });
    expect(expectationOf(blank)).toBe(
      RUBRIC_SOURCE_HINT[blank.judge!.rubricSource],
    );
  });

  it("gives a check row the configured rule, not its title", () => {
    const predicate = { type: "noToolErrors" } as Predicate;
    const row = allRows({
      ...base,
      predicates: { mode: "extend", list: [predicate] },
    }).find((candidate) => candidate.predicate?.type === "noToolErrors");
    if (!row) throw new Error("no check row");
    expect(row.label).toBe("Tool errors (isError)");
    expect(expectationOf(row)).toBe(formatCriterion({ predicate }));
  });
});

describe("the scorer library", () => {
  it("offers every predicate kind exactly once, or the route owns it", () => {
    const offered = scorerLibraryCategories(caseLibraryKinds()).flatMap(
      (category) => category.kinds,
    );
    expect(new Set(offered).size).toBe(offered.length);
    // Three buckets now, and every kind is in exactly one: offered here,
    // owned by the route row, or opt-in (offered only where it replaces an
    // existing control — the spine).
    const covered = new Set([
      ...offered,
      ...ROUTE_OWNED_KINDS,
      ...LIBRARY_OPT_IN_KINDS,
    ]);
    for (const kind of Object.keys(PREDICATE_KIND_LABELS)) {
      expect(covered.has(kind as never)).toBe(true);
    }
  });

  it("offers every kind on the spine except the one the route owns", () => {
    const offered = new Set(spineLibraryKinds());
    for (const kind of Object.keys(PREDICATE_KIND_LABELS)) {
      expect(
        offered.has(kind as never) || ROUTE_OWNED_KINDS.has(kind as never),
      ).toBe(true);
    }
  });

  it("does not offer the kind the route question already owns", () => {
    expect(caseLibraryKinds()).not.toContain("toolCalledWith");
  });
});

describe("the judge", () => {
  const suiteJudgeConfig = {
    goalCompletion: { judgeModel: "anthropic/claude", threshold: 0.8, autoRun: false },
  };

  it("reports what the suite will actually do, and the case's one override", () => {
    const card = buildCaseScorecard({
      ...base,
      suiteJudgeConfig,
      suiteJudgeRubric: {
        criteria: [{ id: "a", label: "A", description: "" }],
      },
    });
    expect(card.judge.judge).toMatchObject({
      model: "anthropic/claude",
      threshold: 0.8,
      suiteCriteriaCount: 1,
      skippedForCase: false,
      runsForCase: true,
      suiteMode: "manual",
    });
  });

  it("says the judge will not run when the case opted out", () => {
    const card = buildCaseScorecard({
      ...base,
      suiteJudgeConfig,
      judgeConfigOverride: { goalCompletion: { enabled: false } },
    });
    expect(card.judge.judge?.skippedForCase).toBe(true);
    expect(card.judge.judge?.runsForCase).toBe(false);
  });

  it("says the judge will not run when the suite turned it off", () => {
    const card = buildCaseScorecard({
      ...base,
      suiteJudgeConfig: { goalCompletion: { enabled: false } },
    });
    expect(card.judge.judge?.suiteMode).toBe("off");
    expect(card.judge.judge?.runsForCase).toBe(false);
  });

  it("names the rubric the backend will actually grade against", () => {
    const route = { kind: "checks" } as const;
    expect(
      deriveRubricSource({ expectedOutput: "  ", route, suiteCriteriaCount: 2 }),
    ).toBe("suite_criteria");
    expect(
      deriveRubricSource({ expectedOutput: "states the email", route, suiteCriteriaCount: 2 }),
    ).toBe("expected_output");
    expect(
      deriveRubricSource({ route: { kind: "noTool" }, suiteCriteriaCount: 2 }),
    ).toBe("assertions");
    expect(deriveRubricSource({ route, suiteCriteriaCount: 0 })).toBe("objective");
  });
});

describe("writers", () => {
  it("writes and clears the only per-case judge field the backend admits", () => {
    expect(withCaseJudgeSkipped(undefined, true)).toEqual({
      goalCompletion: { enabled: false },
    });
    // Clearing must return undefined, not `{}` — the editor sends `null` for
    // undefined, and that is what actually clears the stored override.
    expect(withCaseJudgeSkipped({ goalCompletion: { enabled: false } }, false)).toBeUndefined();
    expect(withCaseJudgeSkipped(undefined, false)).toBeUndefined();
  });

  it("keeps a replace envelope on replace when a scorer is added", () => {
    // A case that deliberately replaced its suite defaults must not be
    // switched back to extending them by the act of adding one more check.
    const next = appendCaseScorer(
      { mode: "replace", list: [] },
      { type: "noToolErrors" } as Predicate,
    );
    expect(next.mode).toBe("replace");
    expect(appendCaseScorer(undefined, { type: "noToolErrors" } as Predicate).mode).toBe(
      "extend",
    );
  });

  it("clears the envelope when the last case scorer is removed", () => {
    const one: CasePredicates = {
      mode: "extend",
      list: [{ type: "noToolErrors" }],
    };
    expect(removeCaseScorer(one, 0)).toBeUndefined();
    expect(
      updateCaseScorer(one, 0, { type: "responseContains", needle: "x" } as Predicate),
    ).toEqual({ mode: "extend", list: [{ type: "responseContains", needle: "x" }] });
  });
});

describe("numbering: action", () => {
  const prompt = (id: string): TestStep => ({
    id,
    kind: "prompt",
    prompt: "ask",
  });
  const check = (id: string): TestStep => ({
    id,
    kind: "assert",
    assertion: { type: "noToolErrors" },
  });
  const click = (id: string): TestStep => ({
    id,
    kind: "interact",
    action: { type: "click", locator: { testId: "x" } },
  });

  const build = (steps: TestStep[], numbering?: "flat" | "action") =>
    buildCaseScorecard({ steps, toolsChoice: "checks", numbering });

  const stepNumbers = (card: ReturnType<typeof buildCaseScorecard>) =>
    card.groups
      .flatMap((group) => group.rows)
      .filter((row) => row.provenance === "step")
      .map((row) => row.stepNumber);

  it("numbers a check by the ACTION it hangs under, not its own offset", () => {
    // Flat numbering calls these checks 2, 3 and 4 — their positions. Under the
    // spine all three hang beneath action 1, and a badge reading "4" would name
    // a step the author cannot see.
    const steps = [prompt("s1"), check("a1"), check("a2"), check("a3")];
    expect(stepNumbers(build(steps, "flat"))).toEqual([2, 3, 4]);
    expect(stepNumbers(build(steps, "action"))).toEqual([1, 1, 1]);
  });

  it("numbers a check under a click by the click's ordinal", () => {
    // The click is action 2 but shares turn 0 with the prompt: turn numbering
    // would put this check under the prompt and mislabel what it grades.
    const steps = [prompt("s1"), check("a1"), click("i1"), check("a2")];
    expect(stepNumbers(build(steps, "action"))).toEqual([1, 2]);
  });

  it("defaults to flat, so surfaces beside the Steps pane are untouched", () => {
    const steps = [prompt("s1"), check("a1")];
    expect(stepNumbers(build(steps))).toEqual(
      stepNumbers(build(steps, "flat")),
    );
  });

  it("leaves a leading check unnumbered rather than inventing an action", () => {
    // An assert before any action belongs to no action; the row falls back to
    // "graded where it sits" instead of claiming a step number.
    expect(stepNumbers(build([check("a0"), prompt("s1")], "action"))).toEqual([
      undefined,
    ]);
  });
});

describe("purposeOf", () => {
  it("gives every predicate kind a purpose that is not its wire type", () => {
    for (const kind of Object.keys(PREDICATE_KIND_LABELS) as PredicateKind[]) {
      const purpose = purposeOf(blankPredicate(kind));
      expect(purpose.length).toBeGreaterThan(0);
      expect(purpose).not.toBe(kind);
      // The purpose says why, so it must not just echo the mechanism label.
      expect(purpose).not.toBe(PREDICATE_KIND_LABELS[kind]);
    }
  });

  it("gives every widget assertion kind a purpose", () => {
    for (const kind of Object.keys(WIDGET_ASSERTION_LABELS) as Array<
      keyof typeof WIDGET_ASSERTION_LABELS
    >) {
      const purpose = purposeOf({ kind } as never);
      expect(purpose.length).toBeGreaterThan(0);
      expect(purpose).not.toBe(kind);
    }
  });

  it("falls back to the type for a kind this build does not know", () => {
    expect(purposeOf({ type: "notARealKind" } as never)).toBe("notARealKind");
  });
});

describe("onlyToolsCalled is offered on the spine and nowhere else", () => {
  it("is not in the suite settings library", () => {
    // The suite page still has the matcher's exclusivity option; offering this
    // beside it would give a reader two controls for one claim.
    const kinds = scorerLibraryCategories().flatMap(
      (category) => category.kinds,
    );
    expect(kinds).not.toContain("onlyToolsCalled");
  });

  it("is not in the pre-spine case library", () => {
    // That page still has the route row's "No tool should be called".
    expect(caseLibraryKinds()).not.toContain("onlyToolsCalled");
  });

  it("IS in the spine's library, which is where it replaces them", () => {
    expect(spineLibraryKinds()).toContain("onlyToolsCalled");
  });

  it("keeps the route's own kind out of every library", () => {
    expect(caseLibraryKinds()).not.toContain("toolCalledWith");
    expect(spineLibraryKinds()).not.toContain("toolCalledWith");
  });

  it("reads as the negative case when the list is empty", () => {
    expect(
      formatCriterion({
        predicate: { type: "onlyToolsCalled", toolNames: [] },
      }),
    ).toBe("No tool should be called");
  });

  it("names the allowed tools when the list is not empty", () => {
    expect(
      formatCriterion({
        predicate: { type: "onlyToolsCalled", toolNames: ["search", "get"] },
      }),
    ).toBe("Only these tools may be called: search, get");
  });

  it("starts blank, so a new check does not assert the negative case", () => {
    // An empty list is a REAL claim; a freshly added check must not make it
    // before the author has said so.
    expect(blankPredicate("onlyToolsCalled")).toEqual({
      type: "onlyToolsCalled",
      toolNames: [],
    });
  });
});

it("removing the last replacement scorer keeps suite defaults excluded", () => {
  expect(
    removeCaseScorer({ mode: "replace", list: [{ type: "noToolErrors" }] }, 0),
  ).toEqual({ mode: "replace", list: [] });
});
