import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";
import type { SuiteCapabilities } from "@/hooks/use-suite-capabilities";
import { CaseScorecard } from "../case-scorecard/case-scorecard";
import type { CaseScorecardInput } from "../case-scorecard/case-scorecard-model";

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: () => false,
}));

const steps: TestStep[] = [
  { id: "s1", kind: "prompt", prompt: "Who am I signed in as?" },
  {
    id: "a1",
    kind: "assert",
    assertion: { type: "firstToolWas", toolName: "get_me" },
  },
  { id: "a2", kind: "assert", assertion: { type: "noToolErrors" } },
];

const baseInput: CaseScorecardInput = {
  steps,
  toolsChoice: "unset",
  predicates: {
    mode: "extend",
    list: [{ type: "finalAssistantMessageNonEmpty" } as Predicate],
  },
  suiteDefaultPredicates: [
    { type: "tokenBudgetUnder", tokens: 4000 } as Predicate,
  ],
  suiteJudgeConfig: {
    goalCompletion: { judgeModel: "anthropic/x", threshold: 0.7, autoRun: true },
  },
};

function renderCard(
  overrides: Partial<Parameters<typeof CaseScorecard>[0]> = {},
) {
  const handlers = {
    onStepPredicateChange: vi.fn(),
    onRemoveStep: vi.fn(),
    onCasePredicateChange: vi.fn(),
    onRemoveCasePredicate: vi.fn(),
    onAddScorer: vi.fn(),
    onExpectedOutputChange: vi.fn(),
    onJudgeSkippedChange: vi.fn(),
    onOpenSuiteSettings: vi.fn(),
    onSetTools: vi.fn(),
    onChooseNoTool: vi.fn(),
    onChooseTools: vi.fn(),
    onAddTool: vi.fn(),
    onSetKind: vi.fn(),
  };
  const result = render(
    <CaseScorecard input={baseInput} {...handlers} {...overrides} />,
  );
  return { ...handlers, ...result, handlers };
}

const rows = () => screen.getAllByTestId("case-scorecard-row");
const rowFor = (label: string) =>
  rows().find((row) => row.textContent?.includes(label))!;

describe("CaseScorecard", () => {
  it("groups scorers by the link of the chain they measure", () => {
    const { container } = renderCard();
    const groups = Array.from(
      container.querySelectorAll("[data-stage-group]"),
    ).map((node) => node.getAttribute("data-stage-group"));
    // Response sits between them under analyzer 11: `noToolErrors` grades the
    // answer coming back, not whether the person got what they asked for.
    // Every other stage the runner measures leads with its built-in runner
    // check; `firstToolWas` expects a call, so Tool call is among them.
    expect(groups).toEqual([
      "connection",
      "discovery",
      "selection",
      "call",
      "response",
      "userValue",
    ]);
    expect(screen.getByText("Selection")).toBeInTheDocument();
    expect(
      screen.getByText("Did the model choose the right tool for the request?"),
    ).toBeInTheDocument();
  });

  it("says who wrote each scorer", () => {
    renderCard();
    expect(rowFor("Require this tool to be reached first")).toHaveAttribute(
      "data-provenance",
      "step",
    );
    expect(rowFor("Catch an empty answer")).toHaveAttribute(
      "data-provenance",
      "case",
    );
    expect(rowFor("Track increases in token usage")).toHaveAttribute(
      "data-provenance",
      "suite",
    );
  });

  it("shows each runner check as a locked Built-in row, not an evaluator", () => {
    renderCard();
    const builtins = rows().filter(
      (row) => row.getAttribute("data-provenance") === "builtin",
    );
    expect(builtins.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Successful connection"),
      expect.stringContaining("Tools listed"),
      expect.stringContaining("Tool call completed"),
      expect.stringContaining("Result returned to the model"),
    ]);
    for (const row of builtins) {
      expect(within(row).getByText("Built-in")).toBeInTheDocument();
      // No role to author, nothing to edit or remove.
      expect(within(row).queryByText("Must pass")).not.toBeInTheDocument();
      expect(within(row).queryByText("Report only")).not.toBeInTheDocument();
      expect(within(row).queryByRole("button")).not.toBeInTheDocument();
      expect(row.textContent).not.toMatch(/assertion/i);
    }
  });

  it("shows the route's arguments as their own locked row at Tool call", () => {
    const { container } = renderCard({
      input: {
        ...baseInput,
        steps: [
          { id: "s1", kind: "prompt", prompt: "Who am I signed in as?" },
          {
            id: "t1",
            kind: "assert",
            assertion: {
              type: "toolCalledWith",
              toolName: "get_me",
              args: { args: {} },
            },
          },
        ],
        toolsChoice: "tools",
      },
    });
    const call = container.querySelector(
      '[data-stage-group="call"]',
    ) as HTMLElement;
    const row = within(call)
      .getAllByTestId("case-scorecard-row")
      .find((r) => r.textContent?.includes("Arguments match"));
    expect(row).toHaveAttribute("data-provenance", "route");
    expect(within(row!).queryByRole("button")).not.toBeInTheDocument();
    // One route question on the page, at Selection.
    expect(screen.getAllByTestId("case-route-row")).toHaveLength(1);
  });

  it("never shows a wire enum", () => {
    const { container } = renderCard();
    expect(container.textContent).not.toMatch(
      /toolCalledAtLeastOnce|firstToolWas|responseContains|noToolErrors|finalAssistantMessageNonEmpty/,
    );
  });

  it("sends an inherited scorer to the suite instead of editing it here", () => {
    const { onOpenSuiteSettings } = renderCard();
    const suite = rowFor("Track increases in token usage");
    expect(
      within(suite).queryByRole("button", { name: /^Remove/ }),
    ).not.toBeInTheDocument();
    within(suite)
      .getByRole("button", { name: "Edit in suite settings" })
      .click();
    expect(onOpenSuiteSettings).toHaveBeenCalled();
  });
});

describe("CaseScorecard — the left rail", () => {
  it("numbers a step by its own position, the way the Steps pane does", () => {
    renderCard();
    const markers = screen
      .getAllByTestId("scorecard-row-marker")
      .map((m) => m.getAttribute("data-step-number"));
    // steps: [prompt, firstToolWas, noToolErrors] → the checks are 2 and 3.
    expect(markers.filter(Boolean)).toEqual(["2", "3"]);
  });

  it("refuses to number a check that runs at no particular moment", () => {
    // Case and suite checks are graded once, together, over the finished
    // transcript. A number would claim a sequence that was never run.
    renderCard();
    for (const provenance of ["case", "suite", "route", "judge"]) {
      const row =
        provenance === "judge"
          ? screen.getByTestId("case-judge-block")
          : provenance === "route"
            ? screen.getByTestId("case-route-row")
            : rows().find(
                (r) => r.getAttribute("data-provenance") === provenance,
              )!;
      const marker = within(row).getAllByTestId("scorecard-row-marker")[0];
      expect(marker).not.toHaveAttribute("data-step-number");
    }
  });

  it("says when each kind of scorer runs", () => {
    renderCard();
    const step = rowFor("No tool errors so far");
    expect(
      within(step).getAllByTestId("scorecard-row-marker")[0],
    ).toHaveAttribute("title", "Step 3: graded when the run reaches it");
    const suite = rowFor("Track increases in token usage");
    expect(
      within(suite).getAllByTestId("scorecard-row-marker")[0],
    ).toHaveAttribute("title", "Graded once, over the finished transcript");
    expect(
      within(screen.getByTestId("case-judge-block")).getAllByTestId(
        "scorecard-row-marker",
      )[0],
    ).toHaveAttribute("title", "Runs last, after every assertion");
  });
});

describe("CaseScorecard — roles", () => {
  const withPolicy = {
    scorers: { checkPolicy: true },
  } as unknown as SuiteCapabilities;

  it("offers Required / Advisory only when the backend accepts a role", () => {
    renderCard({ checkPolicy: false });
    expect(
      screen.queryByRole("group", { name: "Assertion role" }),
    ).not.toBeInTheDocument();

    renderCard({ checkPolicy: true });
    expect(
      screen.getAllByRole("group", { name: "Assertion role" }).length,
    ).toBeGreaterThan(0);
  });

  it("still reports an advisory check honestly when it cannot be edited", () => {
    // Not being able to EDIT a role is not a reason to misreport it: a suite
    // file can author `role: "advisory"` on any backend.
    renderCard({
      checkPolicy: false,
      input: {
        ...baseInput,
        predicates: {
          mode: "extend",
          list: [
            {
              type: "finalAssistantMessageNonEmpty",
              role: "advisory",
              severity: "warn",
            } as Predicate,
          ],
        },
      },
    });
    expect(rowFor("Catch an empty answer")).toHaveAttribute(
      "data-role",
      "advisory",
    );
    expect(
      within(rowFor("Catch an empty answer")).getByText("Report only"),
    ).toBeInTheDocument();
  });

  it("writes a step's role into the step, never into the case predicates", async () => {
    const user = userEvent.setup();
    const { onStepPredicateChange, onCasePredicateChange } = renderCard({
      checkPolicy: true,
    });
    const row = rowFor("No tool errors so far");
    await user.click(within(row).getByRole("button", { name: "Report only" }));
    // No `severity`: a new advisory write no longer carries one.
    expect(onStepPredicateChange).toHaveBeenCalledWith("a2", {
      type: "noToolErrors",
      role: "advisory",
    });
    expect(onCasePredicateChange).not.toHaveBeenCalled();
  });

  it("withholds Required from an observation, the way the suite table does", () => {
    // An observation is a heuristic, and the Zod schema REFUSES a gating one
    // on save. Offering the segment here made the case page — the surface with
    // the most authoring traffic — a control that lies: click Required, get a
    // rejected write with no explanation.
    renderCard({
      checkPolicy: true,
      input: {
        ...baseInput,
        predicates: {
          mode: "extend",
          list: [
            {
              type: "noEndingQuestion",
              role: "advisory",
              severity: "warn",
            } as Predicate,
          ],
        },
      },
    });
    const row = rowFor("Catch an answer that ends by asking");
    const group = within(row).getByRole("group", { name: "Assertion role" });
    expect(
      within(group).queryByRole("button", { name: "Must pass" }),
    ).toBeNull();
    expect(
      within(group).getByRole("button", { name: "Report only" }),
    ).toBeInTheDocument();
  });

  it("does not offer a role on the route, because an advisory route is not a route", () => {
    renderCard({ checkPolicy: true });
    const route = screen.getByTestId("case-route-row");
    expect(
      within(route).queryByRole("group", { name: /role/i }),
    ).not.toBeInTheDocument();
    expect(within(route).getByText("Must pass")).toBeInTheDocument();
  });
});

describe("CaseScorecard — the library", () => {
  it("adds one case-level scorer, open, from a single menu", async () => {
    const user = userEvent.setup();
    const { onAddScorer } = renderCard();
    await user.click(screen.getByRole("button", { name: "Add assertion" }));
    await user.click(screen.getByTestId("add-step-item-check:noToolErrors"));
    expect(onAddScorer).toHaveBeenCalledWith({ type: "noToolErrors" });
  });

  it("does not offer the kind the route question owns", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(screen.getByRole("button", { name: "Add assertion" }));
    expect(
      screen.queryByTestId("add-step-item-check:toolCalledWith"),
    ).toBeNull();
  });
});

describe("CaseScorecard — the judge", () => {
  it("does not promise grading for a pinned tool call with no grading inputs", () => {
    renderCard({
      input: {
        ...baseInput,
        steps: [
          {
            id: "echo",
            kind: "toolCall",
            serverName: "Fixture",
            toolName: "echo",
            arguments: {},
          },
        ],
      },
    });
    expect(screen.getByTestId("case-judge-block")).toHaveAttribute(
      "data-runs",
      "no",
    );
    expect(screen.getByTestId("case-judge-facts")).toHaveTextContent(
      "No AI grading",
    );
    expect(screen.queryByTestId("case-judge-rubric-hint")).toBeNull();
  });

  it.each([
    ["a saved negative flag", { isNegativeTest: true }],
    ["a saved request", { query: "Show the order dashboard" }],
  ])("grades a pinned tool call with %s, as Run Setup does", (_, saved) => {
    renderCard({
      input: {
        ...baseInput,
        ...saved,
        steps: [
          {
            id: "echo",
            kind: "toolCall",
            serverName: "Fixture",
            toolName: "echo",
            arguments: {},
          },
        ],
      },
    });
    expect(screen.getByTestId("case-judge-block")).toHaveAttribute(
      "data-runs",
      "yes",
    );
  });

  it("says what the judge will grade against, and what it will use", () => {
    renderCard();
    expect(screen.getByTestId("case-judge-rubric-hint")).toHaveAttribute(
      "data-rubric-source",
      "objective",
    );
    expect(screen.getByTestId("case-judge-facts").textContent).toContain(
      "anthropic/x",
    );
    expect(screen.getByTestId("case-judge-facts").textContent).toContain(
      "threshold 0.7",
    );
  });

  it("changes its answer as the case gains a goal sentence", () => {
    renderCard({
      input: { ...baseInput, expectedOutput: "states the email address" },
    });
    expect(screen.getByTestId("case-judge-rubric-hint")).toHaveAttribute(
      "data-rubric-source",
      "expected_output",
    );
  });

  it("writes the per-case opt-out", async () => {
    const user = userEvent.setup();
    const { onJudgeSkippedChange } = renderCard();
    await user.click(
      screen.getByRole("switch", { name: "Skip the judge for this case" }),
    );
    expect(onJudgeSkippedChange).toHaveBeenCalledWith(true);
  });

  it("does not offer to skip a judge the suite already turned off", () => {
    // A control with no effect, on a page whose whole job is saying what will
    // happen.
    renderCard({
      input: {
        ...baseInput,
        suiteJudgeConfig: { goalCompletion: { enabled: false } },
      },
    });
    expect(
      screen.queryByRole("switch", { name: "Skip the judge for this case" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("case-judge-facts").textContent).toContain(
      "Judge is off for this suite.",
    );
  });
});

describe("CaseScorecard — read-only", () => {
  it("offers nothing to edit on a frozen trial", () => {
    renderCard({
      readOnly: true,
      input: {
        ...baseInput,
        snapshotPredicates: [{ type: "noToolErrors" } as Predicate],
      },
    });
    expect(
      screen.queryByRole("button", { name: "Add assertion" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "Skip the judge for this case" }),
    ).not.toBeInTheDocument();
    expect(
      rows().some((row) => row.getAttribute("data-provenance") === "snapshot"),
    ).toBe(true);
  });

  it("says when a case is not running its suite's scorers", () => {
    renderCard({
      input: {
        ...baseInput,
        predicates: {
          mode: "replace",
          list: [{ type: "noToolErrors" } as Predicate],
        },
      },
    });
    expect(screen.getByTestId("case-scorecard-replaced").textContent).toContain(
      "1 is not applied",
    );
    expect(
      rows().some((row) => row.getAttribute("data-provenance") === "suite"),
    ).toBe(false);
  });
});

describe("CaseScorecard — the route's tool picker", () => {
  it("says tools are loading instead of leaving a bare text box unexplained", () => {
    renderCard({ availableTools: [], toolsStatus: "loading" });
    expect(screen.getByTestId("simple-case-tools-loading")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Add a tool" })).toBeEnabled();
  });

  it("says a catalogue failed, retries it, and still accepts a typed name", async () => {
    const user = userEvent.setup();
    const onRetryTools = vi.fn();
    const { onAddTool } = renderCard({
      availableTools: [],
      toolsStatus: "error",
      onRetryTools,
    });
    const error = screen.getByTestId("simple-case-tools-error");
    await user.click(within(error).getByRole("button", { name: "Retry" }));
    expect(onRetryTools).toHaveBeenCalledTimes(1);
    await user.type(
      screen.getByRole("textbox", { name: "Add a tool" }),
      "search_EBSCOhost",
    );
    await user.click(screen.getByRole("button", { name: "Add tool" }));
    expect(onAddTool).toHaveBeenCalledWith("search_EBSCOhost");
  });

  it("names a failed server and keeps its tools typeable beside the picker", async () => {
    const user = userEvent.setup();
    const { onAddTool } = renderCard({
      availableTools: ["search_EBSCOhost"],
      toolsStatus: "error",
    });
    expect(
      screen.getByText("+ Add tool to this assertion").closest("button"),
    ).toHaveAttribute("role", "combobox");
    expect(screen.getByTestId("simple-case-tools-error")).toBeVisible();
    await user.type(
      screen.getByRole("textbox", { name: "Add a tool" }),
      "other_server_tool",
    );
    await user.click(screen.getByRole("button", { name: "Add tool" }));
    expect(onAddTool).toHaveBeenCalledWith("other_server_tool");
  });

  it("warns while a typed name is a wildcard pattern", async () => {
    const user = userEvent.setup();
    renderCard({ availableTools: [] });
    const input = screen.getByRole("textbox", { name: "Add a tool" });
    await user.type(input, "EBSCO");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await user.type(input, "*");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Tool names match exactly. Wildcards such as * are not supported.",
    );
  });

  it("drops the typed-name warning with the text box once tools load", async () => {
    const user = userEvent.setup();
    const { rerender, handlers } = renderCard({
      availableTools: ["search_EBSCOhost"],
      toolsStatus: "error",
    });
    await user.type(
      screen.getByRole("textbox", { name: "Add a tool" }),
      "EBSCO*",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Wildcards");
    rerender(
      <CaseScorecard
        input={baseInput}
        {...handlers}
        availableTools={["search_EBSCOhost"]}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Wildcards/)).toBeNull();
  });

  it("offers only the picker once every server has loaded", () => {
    renderCard({ availableTools: ["search_EBSCOhost"] });
    expect(
      screen.queryByRole("textbox", { name: "Add a tool" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the free-text fallback for a server that advertises no tools", () => {
    renderCard({ availableTools: [] });
    expect(screen.getByRole("textbox", { name: "Add a tool" })).toBeVisible();
    expect(
      screen.queryByTestId("simple-case-tools-error"),
    ).not.toBeInTheDocument();
  });
});
