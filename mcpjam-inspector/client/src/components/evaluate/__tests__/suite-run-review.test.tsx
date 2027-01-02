import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SuiteRunReview, SuiteRunReviewContent } from "../suite-run-review";
import { selectReviewTargets } from "../select-review-targets";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { EvalIterationLimitContext } from "../eval-iteration-limit-notice";
import { supportsLiveSkillCases } from "@/lib/evals/case-run-steps";
import type { EvalSuite, EvalCase } from "../../evals/types";
import { toast } from "sonner";
import { useCaseLaunches } from "../case-workspace/pending-case-launches";
vi.mock("sonner", () => ({ toast: { loading: vi.fn(), error: vi.fn() } }));
const suite = {
  _id: "suite",
  name: "Checkout",
  environment: { servers: [] },
  environmentIds: ["env-sonnet", "env-opus"],
  minIterations: 5,
  verdictPolicyVersion: 2,
  verdictPolicyDefaults: { repetitions: 5, passThreshold: 0.8 },
} as EvalSuite;
const cases = [
  { _id: "one", runs: 1, models: [] },
  { _id: "two", runs: 1, models: [] },
] as unknown as EvalCase[];
const environments = [
  { environmentId: "env-sonnet", hostId: "claude", modelId: "sonnet" },
  { environmentId: "env-opus", hostId: "claude", modelId: "opus" },
];
const names = new Map([["claude", "Claude"]]);

describe("suite run review", () => {
  it("opens credit recovery only when credits are the launch blocker", async () => {
    const notifyLimitHit = vi.spyOn(useMCPJamLimitDialogStore.getState(), "notifyLimitHit").mockImplementation(() => {});
    const props = {
      suite,
      cases,
      environments,
      hostNamesById: names,
      onStart: vi.fn(),
      onClose: vi.fn(),
      preflight: {
        disconnected: [],
        removed: [],
        refused: [],
        disabledProviders: [],
        organizationId: "org-eval",
        serverName: (ref: string) => ref,
        outOfCreditsReason: "Out of MCPJam credits",
      },
    };
    const { rerender } = render(<SuiteRunReviewContent {...props} />);
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "See credit options" }));
    expect(notifyLimitHit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: "org-eval",
      limitKind: "total",
      userInitiated: true,
    }));
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    rerender(
      <SuiteRunReviewContent
        {...props}
        preflight={{ ...props.preflight, organizationId: undefined }}
      />,
    );
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "See credit options" })).toBeNull();
    rerender(<SuiteRunReviewContent {...props} disabledReason="A run is already in progress." />);
    expect(screen.queryByRole("button", { name: "See credit options" })).toBeNull();
    notifyLimitHit.mockRestore();
  });

  it("does not offer live skills for a mixed suite", () => {
    expect(supportsLiveSkillCases(cases)).toBe(true);
    expect(
      supportsLiveSkillCases([
        cases[0],
        {
          steps: [
            {
              kind: "toolCall",
              id: "step",
              serverName: "Widget",
              toolName: "render",
              arguments: {},
            },
          ],
        },
      ]),
    ).toBe(false);
  });

  beforeEach(() => {
    localStorage.clear();
    useCaseLaunches.setState({ launches: [] });
    vi.clearAllMocks();
  });

  it.each([
    [undefined, undefined, 5],
    [2, undefined, 2],
    [2, 7, 7],
  ])(
    "seeds repetitions %s with minimum %s as %s",
    (repetitions, minimum, expected) => {
      render(
        <SuiteRunReview
          suite={{
            ...suite,
            minIterations: minimum,
            verdictPolicyDefaults:
              repetitions === undefined
                ? undefined
                : { repetitions, passThreshold: 0.8 },
          }}
          cases={cases}
          environments={environments}
          hostNamesById={names}
          onStart={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByLabelText("Iterations per case")).toHaveValue(
        expected,
      );
    },
  );

  it.each(["Find my account", ""])("keeps case scope and saved suite count with title %s", async (caseTitle) => {
    const user = userEvent.setup();
    localStorage.setItem("mcpjam:suite-run-iterations:suite", "9");
    const onStart = vi.fn();
    render(<SuiteRunReview suite={suite}
      cases={[cases[0]]} caseTitle={caseTitle} initialIterations={2}
      environments={environments} hostNamesById={names} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Set up run" })).toBeVisible();
    expect(screen.getByText(caseTitle || "Untitled test case")).toBeVisible();
    expect(screen.getByText("Each client/model combination runs this test case.")).toBeVisible();
    expect(screen.queryByText(/runs the whole suite/)).toBeNull();
    expect(screen.getByRole("spinbutton")).toHaveValue(2);
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ _id: suite._id }), { iterationOverride: 2, throwOnFailure: true, caseLaunchId: expect.any(String) });
    expect(localStorage.getItem("mcpjam:suite-run-iterations:suite")).toBe("9");
  });

  it.each([
    [1, undefined, 1],
    [2, 9, 2],
    [undefined, 2, 2],
    [0, undefined, 1],
    [11, undefined, 10],
  ])(
    "bounds the case count %s with remembered %s at %s independently of the suite minimum",
    (initial, remembered, expected) => {
      if (remembered !== undefined)
        localStorage.setItem(
          "mcpjam:suite-run-iterations:suite",
          String(remembered),
        );
      render(
        <SuiteRunReview
          suite={suite}
          cases={[cases[0]]}
          caseTitle="Find my account"
          initialIterations={initial}
          environments={environments}
          hostNamesById={names}
          onStart={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByRole("spinbutton")).toHaveValue(expected);
    },
  );

  it.each(["Eval iteration limit reached.", "Cloud sandboxes are unavailable."])(
    "blocks the case sheet for %s", async (disabledReason) => {
      const onStart = vi.fn();
      const onClose = vi.fn();
      render(<SuiteRunReview suite={suite} cases={[cases[0]]} caseTitle=""
        environments={environments} hostNamesById={names} disabledReason={disabledReason}
        onStart={onStart} onClose={onClose} />);
      expect(screen.getByRole("alert")).toHaveTextContent(disabledReason);
      const button = screen.getByRole("button", { name: "Run test case" });
      expect(button).toBeDisabled();
      expect(screen.queryByRole("button", { name: "See upgrade options" })).toBeNull();
      await userEvent.setup().click(button);
      expect(onStart).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "Find my account"])(
    "offers upgrade options from blocked run setup (case: %s)",
    async (caseTitle) => {
      const limit = { reason: "Eval iteration limit reached.", open: vi.fn() };
      const onStart = vi.fn();
      const onClose = vi.fn();
      render(
        <EvalIterationLimitContext.Provider value={limit}>
          <SuiteRunReview
            suite={suite}
            cases={cases}
            caseTitle={caseTitle}
            environments={environments}
            hostNamesById={names}
            disabledReason={limit.reason}
            onStart={onStart}
            onClose={onClose}
          />
        </EvalIterationLimitContext.Provider>,
      );
      expect(screen.getByRole("status")).toHaveTextContent(limit.reason);
      expect(screen.getByRole("button", {
        name: caseTitle ? "Run test case" : "Start run",
      })).toBeDisabled();
      await userEvent.click(screen.getByRole("button", { name: "See upgrade options" }));
      expect(onClose).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledWith({ preserveDraft: true });
      expect(limit.open).toHaveBeenCalledOnce();
      expect(onStart).not.toHaveBeenCalled();
    },
  );

  it("blocks the case sheet when every model it launches is out of credits", async () => {
    const onStart = vi.fn();
    const reason = "Out of MCPJam credits · resets in 3h";
    render(<SuiteRunReview suite={suite} cases={[cases[0]]} caseTitle=""
      environments={environments} hostNamesById={names}
      preflight={{ disconnected: [], removed: [], refused: [], disabledProviders: [],
        outOfCreditsReason: reason, serverName: (ref) => ref }}
      onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByText("Out of MCPJam credits")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upgrade to Pro" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Run test case" });
    expect(button).toBeDisabled();
    await userEvent.setup().click(button);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("blocks launch with the specific setup notice and no repeated footer alert", async () => {
    const onStart = vi.fn();
    const reason = "Choose a judge model from an organization provider.";
    render(
      <SuiteRunReview
        suite={suite}
        cases={[cases[0]]}
        caseTitle=""
        environments={environments}
        hostNamesById={names}
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          orgConfigProblems: [reason],
          serverName: (ref) => ref,
        }}
        onStart={onStart}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId("preflight-notice")).toHaveTextContent(
      "Choose an organization judge model in suite settings.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    const button = screen.getByRole("button", { name: "Run test case" });
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("reports a case launch refusal after closing setup", async () => {
    const onClose = vi.fn();
    render(<SuiteRunReview suite={suite} cases={[cases[0]]} caseTitle=""
      environments={environments} hostNamesById={names}
      onStart={vi.fn().mockRejectedValue(new Error("Eval iteration limit reached."))}
      onClose={onClose} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Run test case" }));
    expect(toast.error).toHaveBeenCalledWith("Eval iteration limit reached.", { id: expect.any(String) });
    expect(onClose).toHaveBeenCalledOnce();
    expect(useCaseLaunches.getState().launches).toEqual([]);
  });

  it("closes case setup and shows pending rows before startup completes", async () => {
    let finish!: () => void;
    const onStart = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const onClose = vi.fn();
    render(<SuiteRunReview suite={suite} cases={[cases[0]]} caseTitle="Case" initialIterations={2}
      environments={environments} hostNamesById={names} onStart={onStart} onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Run test case" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onStart.mock.invocationCallOrder[0]);
    expect(useCaseLaunches.getState().launches[0].rows).toHaveLength(4);
    expect(toast.loading).toHaveBeenCalledOnce();
    await act(async () => finish());
  });

  it("requires a target and never mutates suite defaults", () => {
    expect(() => selectReviewTargets(suite, [])).toThrow("Select at least one");
    expect(() => selectReviewTargets(suite, ["stale"])).toThrow(
      "no longer attached",
    );
    expect(selectReviewTargets(suite, ["env-opus"]).environmentIds).toEqual([
      "env-opus",
    ]);
    expect(suite.environmentIds).toEqual(["env-sonnet", "env-opus"]);
  });
  it("distinguishes unnamed render setups without displaying their models", async () => {
    const onStart = vi.fn();
    render(
      <SuiteRunReview
        suite={suite}
        cases={[
          {
            ...cases[0],
            steps: [
              {
                kind: "toolCall",
                id: "step",
                serverName: "Widget",
                toolName: "render",
                arguments: {},
              },
            ],
          },
        ]}
        environments={environments}
        hostNamesById={names}
        onStart={onStart}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Claude #1")).toBeVisible();
    expect(screen.getByText("Claude #2")).toBeVisible();
    expect(screen.queryByText(/sonnet|opus/i)).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Claude #1" }));
    expect(screen.getByRole("checkbox", { name: "Claude #2" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ environmentIds: ["env-opus"] }),
      expect.anything(),
    );
  });

  it("launches selected targets with a validated one-off iteration count", async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    const close = vi.fn();
    render(
      <SuiteRunReview
        suite={suite}
        cases={cases}
        environments={environments}
        hostNamesById={names}
        onStart={start}
        onClose={close}
      />,
    );
    // Seeded from the suite floor (minIterations 5), not the flat default.
    expect(screen.getByRole("spinbutton")).toHaveValue(5);
    expect(screen.getByLabelText("Iterations per case")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Fewer iterations" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "More iterations" }),
    ).toBeVisible();
    expect(screen.queryByText("1–10 repetitions")).toBeNull();
    expect(
      screen.queryByText("Repeat every case to check consistency."),
    ).toBeNull();
    expect(screen.queryByText("80%")).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Claude · sonnet" }));
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "11");
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    await user.clear(screen.getByRole("spinbutton"));
    await user.type(screen.getByRole("spinbutton"), "4");
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ environmentIds: ["env-opus"] }),
      { iterationOverride: 4, throwOnFailure: true },
    );
    expect(close).toHaveBeenCalledOnce();
  });
  it("waits for a check of an uncertain write before running again", async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    render(
      <SuiteRunReview suite={suite} cases={cases} environments={environments}
        hostNamesById={names} onStart={start} onClose={vi.fn()} uncertainWrites={["create_item"]} />,
    );
    expect(screen.getByText("Running again can repeat create_item.")).toBeVisible();
    const startRun = screen.getByRole("button", { name: "Start run" });
    expect(startRun).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "I checked my server. Run it again." }));
    await user.click(startRun);
    expect(start).toHaveBeenCalledOnce();
  });
  it("reopens with the iteration count of the last started run", async () => {
    const user = userEvent.setup();
    const props = {
      suite: { ...suite, minIterations: undefined },
      cases,
      environments,
      hostNamesById: names,
      onStart: vi.fn(),
      onClose: vi.fn(),
    };
    const { unmount } = render(<SuiteRunReview {...props} />);
    for (let i = 0; i < 4; i++) {
      await user.click(
        screen.getByRole("button", { name: "Fewer iterations" }),
      );
    }
    await user.click(screen.getByRole("button", { name: "Start run" }));
    unmount();
    render(<SuiteRunReview {...props} />);
    expect(screen.getByLabelText("Iterations per case")).toHaveValue(1);
  });
  it("keeps a remembered count above the suite minimum and scoped to its suite", () => {
    localStorage.setItem("mcpjam:suite-run-iterations:suite", "2");
    localStorage.setItem("mcpjam:suite-run-iterations:other", "3");
    const props = {
      cases,
      environments,
      hostNamesById: names,
      onStart: vi.fn(),
      onClose: vi.fn(),
    };
    const { unmount } = render(
      <SuiteRunReview {...props} suite={{ ...suite, minIterations: 4 }} />,
    );
    expect(screen.getByLabelText("Iterations per case")).toHaveValue(4);
    unmount();
    render(
      <SuiteRunReview
        {...props}
        suite={{ ...suite, _id: "third", minIterations: undefined }}
      />,
    );
    expect(screen.getByLabelText("Iterations per case")).toHaveValue(5);
  });
  it("does not remember a count when the run fails to start", async () => {
    const user = userEvent.setup();
    render(
      <SuiteRunReview
        suite={{ ...suite, minIterations: undefined }}
        cases={cases}
        environments={environments}
        hostNamesById={names}
        onStart={vi.fn().mockRejectedValue(new Error("No credits"))}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Fewer iterations" }));
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(await screen.findByText("No credits")).toBeVisible();
    expect(
      localStorage.getItem("mcpjam:suite-run-iterations:suite"),
    ).toBeNull();
  });
  it.each([
    ["runner_without_sandboxes", true],
    ["grading_not_enforce", false],
  ])("links a code-evaluator refusal on rule %s to MCPJam: %s", async (rule, linked) => {
    const refused = Object.assign(new Error("This suite has a Required code evaluator."), {
      reason: "EVAL_CODE_EVALUATORS_UNAVAILABLE",
      rule,
    });
    render(
      <SuiteRunReview suite={suite} cases={cases} environments={environments} hostNamesById={names}
        onStart={vi.fn().mockRejectedValue(refused)} onClose={vi.fn()} />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Start run" }));
    expect(await screen.findByText("This suite has a Required code evaluator.")).toBeVisible();
    const link = screen.queryByRole("link", { name: "Open on MCPJam" });
    expect(Boolean(link)).toBe(linked);
    if (link) expect(link.getAttribute("href")).toBe("https://app.mcpjam.com/evaluate?run=suite");
  });
  it("does not show its own in-progress launch as a blocker", async () => {
    let finish!: () => void;
    const onStart = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const onClose = vi.fn();
    const props = {
      suite,
      cases,
      environments,
      hostNamesById: names,
      onStart,
      onClose,
    };
    const { rerender } = render(<SuiteRunReview {...props} />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Start run" }));
    rerender(
      <SuiteRunReview
        {...props}
        disabledReason="A suite or replay is already in progress."
      />,
    );
    expect(
      screen.queryByText("A suite or replay is already in progress."),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Starting run…" }),
    ).toBeDisabled();
    await act(async () => finish());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("holds launch while pending and preserves selections after failure", async () => {
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    const start = vi.fn(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    const close = vi.fn();
    render(
      <SuiteRunReview
        suite={suite}
        cases={cases}
        environments={environments}
        hostNamesById={names}
        onStart={start}
        onClose={close}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(
      screen.getByRole("button", { name: "Starting run…" }),
    ).toBeDisabled();
    reject(new Error("Connection unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection unavailable",
    );
    expect(close).not.toHaveBeenCalled();
    expect(
      screen.getByRole("checkbox", { name: "Claude · opus" }),
    ).toBeChecked();
  });

  it("opens suite settings from the grading policy action", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onEditSettings = vi.fn();
    render(
      <SuiteRunReview
        suite={suite}
        cases={cases}
        environments={environments}
        hostNamesById={names}
        onStart={vi.fn()}
        onClose={onClose}
        onEditSettings={onEditSettings}
      />,
    );
    expect(
      screen.queryByRole("link", { name: "Suite settings" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Suite settings" }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(onEditSettings).toHaveBeenCalledOnce();
  });

  it("keeps Suite settings on the row naming the servers", () => {
    render(
      <SuiteRunReview
        suite={{ ...suite, projectId: undefined }}
        cases={cases}
        environments={environments}
        hostNamesById={names}
        preflight={{ disconnected: [], removed: [], refused: [], disabledProviders: [],
          serverNames: ["everything"], serverName: (ref) => ref }}
        onStart={vi.fn()}
        onClose={vi.fn()}
        onEditSettings={vi.fn()}
      />,
    );
    const servers = screen.getByTestId("run-review-servers");
    expect(servers).toHaveTextContent("everything");
    expect(servers).toContainElement(
      screen.getByRole("button", { name: "Suite settings" }),
    );
  });
});
