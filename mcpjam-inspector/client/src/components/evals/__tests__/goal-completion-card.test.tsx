import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  GoalCompletionCard,
  SavedRunJudgeRecovery,
} from "../goal-completion-card";
import type { EvalIteration, EvalSuiteRun } from "../types";
import type { ModelDefinition } from "@/shared/types";
import { pickEffort } from "@/test/effort";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const selectedRun = vi.hoisted(() => vi.fn());
vi.mock("../use-selected-run", () => ({ useSelectedRun: selectedRun }));
const member = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/hooks/use-is-member-actor", () => ({ useIsMemberActor: member }));
const request = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: (name: string) =>
    name === "goalCompletion:requestGoalCompletion" ? request : vi.fn(),
}));

// Whether the deployment stores saved selections. Most tests run against one
// that does; one test flips it to prove the card falls back to the bare id.
const capability = vi.hoisted(() => ({ selections: true }));
vi.mock(
  "@/hooks/use-project-environment-capability",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/use-project-environment-capability")
    >()),
    useModelSelectionsSupported: () => capability.selections,
  }),
);

vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: () => <span aria-hidden="true" />,
}));

function makeRun(overrides: Partial<EvalSuiteRun> = {}): EvalSuiteRun {
  return {
    _id: "run-1",
    suiteId: "suite-1",
    createdBy: "user",
    runNumber: 1,
    configRevision: "rev1",
    // Default the snapshot to a configured judge so the card renders the
    // run controls path (the configured behavior). Tests that want the
    // unconfigured CTA pass a run override with `judgeConfig: undefined`.
    configSnapshot: {
      tests: [],
      environment: { servers: [] },
      judgeConfig: { goalCompletion: { enabled: true } },
    },
    status: "completed",
    createdAt: 1,
    completedAt: 2,
    summary: { total: 1, passed: 1, failed: 0, passRate: 1 },
    ...overrides,
  };
}

function makeIteration(overrides: Partial<EvalIteration> = {}): EvalIteration {
  return {
    _id: "iter-1",
    createdBy: "user",
    createdAt: 1,
    iterationNumber: 1,
    updatedAt: 2,
    status: "completed",
    result: "passed",
    actualToolCalls: [],
    tokensUsed: 0,
    testCaseSnapshot: {
      caseKey: "ck-1",
      title: "Weather lookup",
      query: "q",
      provider: "openai",
      model: "gpt",
      expectedToolCalls: [],
    },
    ...overrides,
  };
}

const baseProps = {
  run: makeRun(),
  iterations: [makeIteration()],
  goalCompletion: null,
  availableModels: [],
  pending: false,
  requested: false,
  failedGeneration: false,
  error: null,
  onRun: vi.fn(),
};

describe("Evaluate saved run judge", () => {
  const grade = {
    modelUsed: "custom:acme/qwen",
    threshold: 0.7,
    generatedAt: 1,
    summary: "Completed",
    cases: [
      { caseKey: "ck-1", score: 1, passed: true, reason: "OK", rubricHits: [] },
    ],
  };
  const run = makeRun({
    goalCompletionStatus: "completed",
    goalCompletion: grade,
  });
  const props = {
    run,
    iterations: baseProps.iterations,
    availableModels: [],
    onAddProvider: null,
  };

  it("only regrades on click, using the organization default once", async () => {
    selectedRun.mockReturnValue({ run });
    request.mockClear();
    render(<SavedRunJudgeRecovery {...props} requireOrgKeys orgDefaultReady />);
    expect(request).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Re-run judge" });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    expect(request.mock.calls).toEqual([
      [{ suiteRunId: run._id, force: true }],
    ]);
  });

  const judge: ModelDefinition = {
    id: "anthropic/claude-haiku-4.5",
    name: "Claude Haiku 4.5",
    provider: "anthropic",
    hosted: true,
  };
  const selection = {
    modelId: String(judge.id),
    source: "hosted",
    fallback: { provider: "none", model: "none" },
  } as const;

  async function pickJudge() {
    await userEvent.click(screen.getByRole("button", { name: "Judge model" }));
    await userEvent.type(screen.getByPlaceholderText("Search models"), "Haiku");
    await userEvent.click(screen.getByRole("option", { name: /Claude Haiku/ }));
  }

  it.each(["all error", "job failure"])(
    "allows another judge after a regrade ends in %s",
    async (failure) => {
      const card = (
        <SavedRunJudgeRecovery {...props} availableModels={[judge]} />
      );
      selectedRun.mockReturnValue({ run });
      request.mockClear();
      const view = render(card);
      await userEvent.click(
        screen.getByRole("button", { name: "Re-run judge" }),
      );
      selectedRun.mockReturnValue({
        run: { ...run, goalCompletionStatus: "pending" },
      });
      view.rerender(
        <SavedRunJudgeRecovery {...props} availableModels={[judge]} />,
      );
      expect(screen.getByText(/Grading recorded traces/)).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Judge model" }),
      ).toBeDisabled();
      const pending = screen.getByRole("button", { name: "Re-run judge" });
      expect(pending).toBeDisabled();
      await userEvent.click(pending);
      selectedRun.mockReturnValue({
        run: {
          ...run,
          goalCompletionStatus: "failed",
          goalCompletion:
            failure === "all error"
              ? { ...grade, cases: [{ ...grade.cases[0], status: "error" }] }
              : undefined,
          judgeConfigOverride: { goalCompletion: { threshold: 0.9 } },
        },
      });
      view.rerender(card);
      expect(request).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
      await pickJudge();
      await userEvent.click(
        screen.getByRole("button", { name: "Regrade all" }),
      );
      expect(request).toHaveBeenLastCalledWith({
        suiteRunId: run._id,
        force: true,
        runOverride: {
          judgeModel: judge.id,
          judgeSelection: selection,
          threshold: 0.9,
        },
      });
    },
  );

  it("unlocks failed-only retry if a new job fails before replacing the old grade", async () => {
    selectedRun.mockReturnValue({ run });
    request.mockClear();
    const view = render(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Re-run judge" }));
    selectedRun.mockReturnValue({
      run: {
        ...run,
        goalCompletionStatus: "failed",
        goalCompletionJobId: "next-job",
        goalCompletionErrorCode: "iteration_limit",
        goalCompletionStageFanout: "failed",
      },
    });
    view.rerender(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(request.mock.calls).toEqual([
      [{ suiteRunId: run._id, force: true }],
      [{ suiteRunId: run._id, force: true, scope: "failed" }],
    ]);
  });

  it("does not carry progress to a different pending run", async () => {
    selectedRun.mockReturnValue({ run });
    request.mockClear();
    const view = render(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Re-run judge" }));
    const other = makeRun({ _id: "other", goalCompletionStatus: "pending" });
    selectedRun.mockReturnValue({ run: other });
    view.rerender(<SavedRunJudgeRecovery {...props} run={other} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reuses a run enable over a disabled snapshot unless the current suite is off", async () => {
    selectedRun.mockReturnValue({
      run: {
        ...run,
        configSnapshot: { judgeConfig: { goalCompletion: { enabled: false } } },
        judgeConfigOverride: { goalCompletion: { enabled: true } },
      },
    });
    request.mockClear();
    const view = render(
      <SavedRunJudgeRecovery
        {...props}
        currentSuiteJudgeConfig={{ goalCompletion: { enabled: false } }}
      />,
    );
    expect(screen.queryByText("Re-run judge")).toBeNull();
    view.rerender(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Re-run judge" }));
    expect(request.mock.calls).toEqual([
      [{ suiteRunId: run._id, force: true, runOverride: { enabled: true } }],
    ]);
  });

  it.each([
    { reset: false, thresholdOnly: false },
    { reset: true, thresholdOnly: false },
    { reset: false, thresholdOnly: true },
    { reset: true, thresholdOnly: true },
  ])(
    "restores suite threshold only on explicit selection (reset: $reset, threshold only: $thresholdOnly)",
    async ({ reset, thresholdOnly }) => {
      const mini: ModelDefinition = {
        id: "openai/gpt-5.4-mini",
        name: "GPT-5.4 Mini",
        provider: "openai",
        hosted: true,
      };
      const override = thresholdOnly
        ? { threshold: 0.9 }
        : { judgeModel: "openai/gpt-5.4-mini", threshold: 0.9 };
      const saved = makeRun({
        ...run,
        configSnapshot: {
          tests: [],
          environment: { servers: [] },
          judgeConfig: {
            goalCompletion: {
              judgeModel: String(judge.id),
              judgeSelection: selection,
              threshold: 0.7,
            },
          },
        },
        judgeConfigOverride: { goalCompletion: override },
      });
      const onRun = vi.fn();
      render(
        <GoalCompletionCard
          {...baseProps}
          run={saved}
          goalCompletion={grade}
          availableModels={[judge, mini]}
          onRun={onRun}
          onAddProvider={null}
        />,
      );
      if (reset && thresholdOnly) {
        await userEvent.click(
          screen.getByRole("button", { name: "Judge model" }),
        );
        await userEvent.click(screen.getByRole("option", { name: /Mini/i }));
      }
      if (reset) await pickJudge();
      await userEvent.click(
        screen.getByRole("button", { name: "Re-run judge" }),
      );
      expect(onRun).toHaveBeenCalledWith(
        reset ? {} : { runOverride: override },
        true,
      );
    },
  );

  it("only retries failed grades in a mixed result", async () => {
    const failed = { ...grade.cases[0], caseKey: "other", status: "error" };
    selectedRun.mockReturnValue({
      run: {
        ...run,
        goalCompletion: { ...grade, cases: [...grade.cases, failed] },
        judgeConfigOverride: { goalCompletion: { threshold: 0.8 } },
      },
    });
    request.mockClear();
    render(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Retry grading" }),
    );
    expect(request.mock.calls).toEqual([
      [{ suiteRunId: run._id, force: true, scope: "failed" }],
    ]);
  });

  it("retains a saved advisory override on a required suite", async () => {
    const override = { role: "advisory", threshold: 0.9, severity: "warn" };
    selectedRun.mockReturnValue({
      run: {
        ...run,
        configSnapshot: {
          judgeConfig: { goalCompletion: { role: "required" } },
        },
        judgeConfigOverride: { goalCompletion: override },
      },
    });
    request.mockClear();
    render(<SavedRunJudgeRecovery {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Re-run judge" }));
    expect(request.mock.calls).toEqual([
      [{ suiteRunId: run._id, force: true, runOverride: override }],
    ]);
  });

  it.each([
    { status: "running" },
    { goalCompletionStatus: "pending" },
    { goalCompletionStageFanout: "pending" },
    { goalCompletion: undefined },
    { judgeConfigOverride: { goalCompletion: { enabled: false } } },
    ...[{ role: "required" }, { role: "gating" }, { enabled: false }].map(
      (goalCompletion) => ({
        configSnapshot: { judgeConfig: { goalCompletion } },
      }),
    ),
  ])("does not regrade a cached result over live state %j", (patch) => {
    selectedRun.mockReturnValue({ run: { ...run, ...patch } });
    render(<SavedRunJudgeRecovery {...props} />);
    expect(screen.queryByText("Re-run judge")).toBeNull();
  });

  it("waits for member access and a readable live run", () => {
    selectedRun.mockReturnValue({ run: null, isLoading: true });
    const view = render(<SavedRunJudgeRecovery {...props} />);
    expect(screen.queryByText("Re-run judge")).toBeNull();
    selectedRun.mockReturnValue({ run });
    member.mockReturnValueOnce(false);
    view.rerender(<SavedRunJudgeRecovery {...props} />);
    expect(screen.queryByText("Re-run judge")).toBeNull();
  });
});

describe("GoalCompletionCard", () => {
  it("associates each judge model label with its own picker", () => {
    render(
      <>
        <GoalCompletionCard {...baseProps} label="First" />
        <GoalCompletionCard {...baseProps} label="Second" />
      </>,
    );
    const labels = screen.getAllByText("Judge model");
    const pickers = screen.getAllByRole("button", { name: "Judge model" });
    expect(labels[0]).toHaveAttribute("for", pickers[0].id);
    expect(labels[1]).toHaveAttribute("for", pickers[1].id);
    expect(pickers[0].id).not.toBe(pickers[1].id);
  });

  it("offers recovery when a live refusal arrives for a cached sibling", () => {
    const run = makeRun({ _id: "sibling" });
    selectedRun.mockImplementation((_suiteId, runId) => ({
      run:
        runId === run._id
          ? {
              ...run,
              goalCompletionStatus: "failed",
              goalCompletionErrorCode: "org_keys_required",
            }
          : null,
    }));
    render(
      <SavedRunJudgeRecovery
        run={run}
        iterations={baseProps.iterations}
        availableModels={[]}
        requireOrgKeys
        onAddProvider={null}
      />,
    );
    expect(
      screen.getByText(/Grading needs an organization judge model/),
    ).toBeVisible();
  });

  it("shows only new-run recovery for a capped required saved run", () => {
    const run = makeRun({
      goalCompletionStatus: "failed",
      goalCompletionErrorCode: "judge_job_cap_reached",
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        judgeConfig: { goalCompletion: { role: "required" } },
      },
    });
    selectedRun.mockReturnValue({ run });
    request.mockClear();
    render(
      <SavedRunJudgeRecovery
        run={run}
        iterations={baseProps.iterations}
        availableModels={[]}
        onEditJudge={vi.fn()}
        onAddProvider={null}
      />,
    );
    expect(screen.getByText(/then start a new run/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Retry|Judge model|Regrade/i }),
    ).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows the judge limit and model picker for a capped saved run", () => {
    const run = makeRun({
      goalCompletionStatus: "failed",
      goalCompletionErrorCode: "judge_job_cap_reached",
    });
    selectedRun.mockReturnValue({ run });
    render(
      <SavedRunJudgeRecovery
        run={run}
        iterations={baseProps.iterations}
        availableModels={[]}
        onAddProvider={null}
      />,
    );
    expect(
      screen.getByText(
        "This run reached its judge spending limit. Try again with a smaller judge model.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Judge model" })).toBeVisible();
    expect(screen.queryByText(/billing|credits/i)).toBeNull();
  });

  it("offers a Run judge control before any run", () => {
    render(<GoalCompletionCard {...baseProps} onRun={vi.fn()} />);
    expect(screen.getByText("LLM as Judge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeEnabled();
    expect(screen.getByText("Not run yet")).toBeInTheDocument();
  });

  it("runs the judge against the suite config (no override) by default", async () => {
    const onRun = vi.fn();
    const user = userEvent.setup();
    render(<GoalCompletionCard {...baseProps} onRun={onRun} />);

    await user.click(screen.getByRole("button", { name: /Run judge/i }));

    // V2 semantic: when the card's inputs equal the suite-configured values
    // (here both fall back to managed defaults), `runOverride` is undefined
    // and the backend explicitly clears any previously persisted run
    // override. This is the "re-running without re-confirming exploration
    // returns to the suite contract" property the plan requires.
    expect(onRun).toHaveBeenCalledWith({ runOverride: undefined }, false);
  });

  it("surfaces only the cases where the judge DISAGREES with pass/fail", () => {
    // ck-1: deterministic PASS, judge below threshold → disagreement.
    // ck-2: deterministic FAIL, judge meets goal → disagreement.
    // ck-3: deterministic PASS, judge meets goal → agrees (hidden from rail).
    const iterations: EvalIteration[] = [
      makeIteration({
        _id: "i1",
        resultSource: "reported",
        result: "passed",
        testCaseSnapshot: {
          caseKey: "ck-1",
          title: "Weather lookup",
          query: "q",
          provider: "openai",
          model: "gpt",
          expectedToolCalls: [],
        },
      }),
      makeIteration({
        _id: "i2",
        resultSource: "reported",
        result: "failed",
        testCaseSnapshot: {
          caseKey: "ck-2",
          title: "Cart action",
          query: "q",
          provider: "openai",
          model: "gpt",
          expectedToolCalls: [],
        },
      }),
      makeIteration({
        _id: "i3",
        resultSource: "reported",
        result: "passed",
        testCaseSnapshot: {
          caseKey: "ck-3",
          title: "Browse catalog",
          query: "q",
          provider: "openai",
          model: "gpt",
          expectedToolCalls: [],
        },
      }),
    ];
    const goalCompletion: EvalSuiteRun["goalCompletion"] = {
      summary: "Two cases diverged from the tool-call verdict.",
      generatedAt: 1,
      modelUsed: "openai/gpt-5.4-mini",
      threshold: 0.7,
      cases: [
        {
          caseKey: "ck-1",
          score: 0.3,
          passed: false,
          reason: "Final answer omitted the temperature.",
          rubricHits: [],
        },
        {
          caseKey: "ck-2",
          score: 0.9,
          passed: true,
          reason: "Cart was updated via add_to_cart despite no final text.",
          rubricHits: [],
        },
        {
          caseKey: "ck-3",
          score: 0.95,
          passed: true,
          reason: "Listed catalog as expected.",
          rubricHits: [],
        },
      ],
    };
    render(
      <GoalCompletionCard
        {...baseProps}
        iterations={iterations}
        goalCompletion={goalCompletion}
        onRun={vi.fn()}
      />,
    );

    // Run-level summary stays.
    expect(
      screen.getByText("Two cases diverged from the tool-call verdict."),
    ).toBeInTheDocument();
    // Only the two disagreements are listed.
    expect(
      screen.getByText(/Disagrees with pass\/fail · 2/),
    ).toBeInTheDocument();
    expect(screen.getByText("Weather lookup")).toBeInTheDocument();
    expect(screen.getByText("Cart action")).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(screen.getByText("meets goal")).toBeInTheDocument();
    expect(screen.getByText("below threshold")).toBeInTheDocument();
    expect(
      screen.getByText("Final answer omitted the temperature."),
    ).toBeInTheDocument();
    // The AGREEING case is NOT dumped into the rail (it's inline on the table).
    expect(screen.queryByText("Browse catalog")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Listed catalog as expected."),
    ).not.toBeInTheDocument();
    // Advisory framing + re-run.
    expect(
      screen.getByText(/Advisory only\. This grade never changes/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Re-run judge/i }),
    ).toBeInTheDocument();
  });

  it("shows an 'all agree' summary when no case disagrees", () => {
    const goalCompletion: EvalSuiteRun["goalCompletion"] = {
      summary: "Everything lined up.",
      generatedAt: 1,
      modelUsed: "openai/gpt-5.4-mini",
      threshold: 0.7,
      cases: [
        {
          caseKey: "ck-1",
          score: 0.9,
          passed: true,
          reason: "Returned the forecast.",
          rubricHits: [],
        },
      ],
    };
    render(
      <GoalCompletionCard
        {...baseProps}
        goalCompletion={goalCompletion}
        onRun={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/agree with the deterministic pass\/fail/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Disagrees with pass\/fail/),
    ).not.toBeInTheDocument();
  });

  it("disables running while a grade is pending", () => {
    render(<GoalCompletionCard {...baseProps} pending onRun={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeDisabled();
    expect(screen.getByText(/Grading recorded traces/i)).toBeInTheDocument();
  });

  it("disables running once a request is in flight (no duplicate judge calls)", () => {
    // After a click, `requested` is true before the run doc flips to pending;
    // the button must already be disabled so a second click can't double-spend.
    render(<GoalCompletionCard {...baseProps} requested onRun={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeDisabled();
  });

  it("shows a grading state (not stale scores) during a re-run gap", () => {
    // requested=true with a prior result still on the run: the card must show
    // the in-flight state rather than the previous run's scores as if current.
    const goalCompletion: EvalSuiteRun["goalCompletion"] = {
      summary: "prior run",
      generatedAt: 1,
      modelUsed: "openai/gpt-5.4-mini",
      threshold: 0.7,
      cases: [
        {
          caseKey: "ck-1",
          score: 0.8,
          passed: true,
          reason: "old reason",
          rubricHits: [],
        },
      ],
    };
    render(
      <GoalCompletionCard
        {...baseProps}
        requested
        goalCompletion={goalCompletion}
        onRun={vi.fn()}
      />,
    );
    expect(screen.getByText(/Grading recorded traces/i)).toBeInTheDocument();
    expect(screen.getByText("Requesting…")).toBeInTheDocument();
    // Stale score / reason from the previous run must not be displayed.
    expect(screen.queryByText("80%")).not.toBeInTheDocument();
    expect(screen.queryByText("old reason")).not.toBeInTheDocument();
  });

  it("forces a re-request when retrying a failed run", async () => {
    const onRun = vi.fn();
    const user = userEvent.setup();
    // Failed with no stored result: the main control must still pass force.
    render(
      <GoalCompletionCard
        {...baseProps}
        failedGeneration
        goalCompletion={null}
        onRun={onRun}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Run judge/i }));
    expect(onRun).toHaveBeenCalledWith(
      { runOverride: undefined, scope: "failed" },
      true,
    );
  });

  it("shows run controls by default when the snapshot has no explicit enable", () => {
    // Default-on semantics matching GOAL_COMPLETION_DEFAULTS (`enabled: true`):
    // an unconfigured snapshot resolves to enabled and surfaces controls.
    // Cost is gated by autoRun: false + the explicit click.
    const unconfiguredRun = makeRun({
      configSnapshot: { tests: [], environment: { servers: [] } },
    });
    render(
      <GoalCompletionCard
        {...baseProps}
        run={unconfiguredRun}
        onRun={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeEnabled();
    expect(
      screen.queryByText(/Disabled in suite settings/i),
    ).not.toBeInTheDocument();
  });

  it("hides run controls when the snapshot explicitly disabled the judge", () => {
    const disabledRun = makeRun({
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        judgeConfig: { goalCompletion: { enabled: false } },
      },
    });
    render(
      <GoalCompletionCard {...baseProps} run={disabledRun} onRun={vi.fn()} />,
    );
    expect(
      screen.queryByRole("button", { name: /Run judge/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Disabled in suite settings/i)).toBeInTheDocument();
  });

  it("re-enables run controls when the current suite is enabled, even if the snapshot disabled it", () => {
    // Real-world fix: user ran a suite when the judge was off, then
    // enabled it later. The snapshot says off, but currentSuiteJudgeConfig
    // says on — let the user trigger a re-run instead of locking them out.
    const oldRun = makeRun({
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        judgeConfig: { goalCompletion: { enabled: false } },
      },
    });
    render(
      <GoalCompletionCard
        {...baseProps}
        run={oldRun}
        onRun={vi.fn()}
        currentSuiteJudgeConfig={{ goalCompletion: { enabled: true } }}
      />,
    );
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeEnabled();
    expect(
      screen.queryByText(/Disabled in suite settings/i),
    ).not.toBeInTheDocument();
  });

  it("renders a prominent override banner when the run carries a judge override", () => {
    const runWithOverride = makeRun({
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        judgeConfig: {
          goalCompletion: {
            enabled: true,
            judgeModel: "openai/gpt-5.4-mini",
            threshold: 0.7,
          },
        },
      },
      judgeConfigOverride: {
        goalCompletion: { threshold: 0.85 },
      },
    });
    render(
      <GoalCompletionCard
        {...baseProps}
        run={runWithOverride}
        onRun={vi.fn()}
      />,
    );
    expect(screen.getByText(/This run used an override/i)).toBeInTheDocument();
    // Suite default + run override are shown side-by-side so the user
    // sees why this run's scores aren't suite-contract calibrated.
    expect(screen.getByText(/Suite default:/)).toBeInTheDocument();
    expect(
      screen.getByText(/openai\/gpt-5\.4-mini @ 0\.7/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/openai\/gpt-5\.4-mini @ 0\.85/),
    ).toBeInTheDocument();
  });
});

describe("GoalCompletionCard judge model picker (purpose: judge)", () => {
  const hosted: ModelDefinition = {
    id: "anthropic/claude-haiku-4.5",
    name: "Claude Haiku 4.5",
    provider: "anthropic",
    hosted: true,
  };
  const ineligibleHosted: ModelDefinition = {
    id: "openai/gpt-5-mini",
    name: "GPT-5 Mini",
    provider: "openai",
    hosted: true,
    catalogObservedAt: 1_790_000_000_000,
    judgeEligible: false,
  };
  const bareByok: ModelDefinition = {
    id: "gpt-4o",
    name: "GPT-4o (own key)",
    provider: "openai",
    hosted: false,
  };

  const mini: ModelDefinition = {
    id: "openai/gpt-5.4-mini",
    name: "GPT-5.4 Mini",
    provider: "openai",
    hosted: true,
  };
  it.each([
    { model: hosted, explicit: true, error: "judge_job_cap_reached" },
    { model: hosted, explicit: false, error: "judge_job_cap_reached" },
    { model: mini, explicit: true, error: "judge_job_cap_reached" },
    { model: mini, explicit: false, error: "judge_job_cap_reached" },
    { model: hosted, explicit: false, error: "judge_context_limit" },
  ])(
    "clears the override after $error on return to $model.name (explicit: $explicit)",
    async ({ model, explicit, error }) => {
      const onRun = vi.fn();
      const user = userEvent.setup();
      const run = makeRun({
        goalCompletionStatus: "failed",
        goalCompletionErrorCode: error,
        judgeConfigOverride: {
          goalCompletion: { judgeModel: "openai/gpt-5.5" },
        },
        configSnapshot: {
          tests: [],
          environment: { servers: [] },
          judgeConfig: {
            goalCompletion: {
              enabled: true,
              judgeModel: model.id,
              judgeSelection: explicit
                ? {
                    source: "hosted",
                    modelId: model.id,
                    fallback: { provider: "none", model: "none" },
                  }
                : undefined,
            },
          },
        },
      });
      render(
        <GoalCompletionCard
          {...baseProps}
          run={run}
          failedGeneration
          availableModels={[model]}
          onRun={onRun}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Judge model" }));
      await user.click(
        screen.getByRole("option", { name: new RegExp(model.name) }),
      );
      await user.click(screen.getByRole("button", { name: "Regrade all" }));
      expect(onRun).toHaveBeenCalledWith({ runOverride: undefined }, true);
    },
  );

  it("runs with an override for the picked judge-eligible hosted model", async () => {
    const onRun = vi.fn();
    const user = userEvent.setup();
    render(
      <GoalCompletionCard
        {...baseProps}
        availableModels={[hosted, ineligibleHosted, bareByok]}
        onRun={onRun}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Judge model" }));
    expect(screen.queryByText("GPT-5 Mini")).not.toBeInTheDocument();
    expect(screen.queryByText("GPT-4o (own key)")).not.toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: /Claude Haiku 4\.5/ }));
    expect(
      screen.getByRole("button", { name: "Judge model" }),
    ).toHaveTextContent("Claude Haiku 4.5");
    await user.click(screen.getByRole("button", { name: /Run judge/i }));
    expect(onRun).toHaveBeenCalledWith(
      {
        runOverride: {
          judgeModel: "anthropic/claude-haiku-4.5",
          judgeSelection: {
            modelId: "anthropic/claude-haiku-4.5",
            source: "hosted",
            fallback: { provider: "none", model: "none" },
          },
        },
      },
      false,
    );
  });

  it("sends the judge model alone to a deployment without saved selections", async () => {
    capability.selections = false;
    try {
      const onRun = vi.fn();
      const user = userEvent.setup();
      render(
        <GoalCompletionCard
          {...baseProps}
          availableModels={[hosted, ineligibleHosted, bareByok]}
          onRun={onRun}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Judge model" }));
      await user.click(
        screen.getByRole("option", { name: /Claude Haiku 4\.5/ }),
      );
      await user.click(screen.getByRole("button", { name: /Run judge/i }));
      expect(onRun).toHaveBeenCalledWith(
        { runOverride: { judgeModel: "anthropic/claude-haiku-4.5" } },
        false,
      );
    } finally {
      capability.selections = true;
    }
  });

  it("shows a saved ineligible judge as the current value, disabled", async () => {
    const user = userEvent.setup();
    render(
      <GoalCompletionCard
        {...baseProps}
        run={makeRun({
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: {
              goalCompletion: {
                enabled: true,
                judgeModel: "openai/gpt-5-mini",
              },
            },
          },
        })}
        availableModels={[hosted, ineligibleHosted]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Judge model" }));
    const current = screen.getByRole("option", { name: /GPT-5 Mini/ });
    expect(current).toHaveAttribute("aria-disabled", "true");
    expect(current).toHaveTextContent("Not eligible");
  });

  it("uses a ready default, not the model recorded by a previous grade", async () => {
    const onRun = vi.fn();
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        goalCompletion={{
          modelUsed: "anthropic/claude-haiku-4.5",
          threshold: 0.7,
          generatedAt: 1,
          summary: "",
          cases: [],
        }}
        onRun={onRun}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Judge model" }),
    ).toHaveTextContent("Organization default");
    await userEvent.click(screen.getByRole("button", { name: "Re-run judge" }));
    expect(onRun).toHaveBeenCalledWith({}, true);
  });

  it("retries a failed inherited judge without sending settings", async () => {
    const onRun = vi.fn();
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        failedGeneration
        run={makeRun({
          judgeConfigOverride: { goalCompletion: { threshold: 0.8 } },
        })}
        onRun={onRun}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRun.mock.calls).toStrictEqual([[{ scope: "failed" }, true]]);
  });

  it.each([true, false])(
    "only inherits a hosted default ID when backfilled (backfill: %s)",
    (backfilled) => {
      const goalCompletion = {
        judgeModel: "openai/gpt-5.4-mini",
        judgeSelection: {
          modelId: "openai/gpt-5.4-mini",
          source: "hosted",
          fallback: { provider: "none", model: "none" },
        },
        ...(backfilled ? { judgeSelectionOrigin: "backfill" } : {}),
      } as const;
      render(
        <GoalCompletionCard
          {...baseProps}
          requireOrgKeys
          orgDefaultReady
          run={makeRun({
            configSnapshot: {
              tests: [],
              environment: { servers: [] },
              judgeConfig: { goalCompletion },
            },
          })}
        />,
      );
      const button = screen.getByRole("button", { name: "Run judge" });
      if (backfilled) expect(button).toBeEnabled();
      else expect(button).toBeDisabled();
    },
  );

  it("does not inherit an unknown default", () => {
    render(<GoalCompletionCard {...baseProps} requireOrgKeys />);
    expect(screen.getByRole("button", { name: "Run judge" })).toBeDisabled();
  });

  it("does not reopen a final verdict when a default is ready", () => {
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        run={makeRun({
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: { goalCompletion: { role: "required" } },
          },
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Run judge" })).toBeNull();
  });

  it("keeps Run judge disabled under the org key policy until an organization judge is chosen", () => {
    // A saved hosted judge (not the default) is no more runnable than an
    // unset one while the organization requires its own keys.
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        run={makeRun({
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: {
              goalCompletion: {
                enabled: true,
                judgeModel: "anthropic/claude-haiku-4.5",
              },
            },
          },
        })}
        availableModels={[hosted]}
      />,
    );
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeDisabled();
  });

  it("under the org key policy, runs a saved organization judge only while the picker still offers it", () => {
    const orgJudgeRow: ModelDefinition = {
      id: "claude-sonnet-4-5",
      name: "Claude Sonnet 4.5",
      provider: "anthropic",
      hosted: false,
      orgProvider: { providerKey: "anthropic", id: "orgprov_anthropic" },
      judgeEligible: true,
    };
    const run = makeRun({
      configSnapshot: {
        tests: [],
        environment: { servers: [] },
        judgeConfig: {
          goalCompletion: {
            enabled: true,
            judgeModel: "anthropic/claude-sonnet-4.5",
            judgeSelection: {
              modelId: "anthropic/claude-sonnet-4.5",
              source: "org",
              connectionRef: { kind: "orgProvider", id: "orgprov_anthropic" },
              nativeModelId: "claude-sonnet-4-5",
              fallback: { provider: "none", model: "none" },
            },
          },
        },
      } as never,
    });
    const { unmount } = render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        run={run}
        availableModels={[orgJudgeRow]}
      />,
    );
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeEnabled();
    unmount();
    // The deployment cannot preserve the chosen organization connection.
    capability.selections = false;
    try {
      const legacy = render(
        <GoalCompletionCard
          {...baseProps}
          requireOrgKeys
          orgDefaultReady
          run={run}
          availableModels={[orgJudgeRow]}
        />,
      );
      expect(screen.getByRole("button", { name: /Run judge/i })).toBeDisabled();
      legacy.unmount();
    } finally {
      capability.selections = true;
    }
    // The connection was removed: the saved judge is no longer offered.
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        orgDefaultReady
        run={run}
        availableModels={[]}
      />,
    );
    expect(screen.getByRole("button", { name: /Run judge/i })).toBeDisabled();
  });

  it.each([true, false])(
    "keeps a saved run judge on retry and full regrade (failed: %s)",
    async (failedGeneration) => {
      const onRun = vi.fn();
      const choice = {
        judgeModel: "anthropic/claude-sonnet-4.5",
        threshold: 0.9,
        judgeSelection: {
          modelId: "anthropic/claude-sonnet-4.5",
          source: "org",
          connectionRef: { kind: "orgProvider", id: "orgprov_anthropic" },
          nativeModelId: "claude-sonnet-4-5",
          fallback: { provider: "none", model: "none" },
        },
      } as const;
      render(
        <GoalCompletionCard
          {...baseProps}
          requireOrgKeys
          orgDefaultReady
          onRun={onRun}
          failedGeneration={failedGeneration}
          run={makeRun({ judgeConfigOverride: { goalCompletion: choice } })}
          availableModels={[
            {
              id: "claude-sonnet-4-5",
              name: "Claude Sonnet 4.5",
              provider: "anthropic",
              hosted: false,
              orgProvider: {
                providerKey: "anthropic",
                id: "orgprov_anthropic",
              },
              judgeEligible: true,
            },
          ]}
        />,
      );
      const name = failedGeneration ? "Retry" : "Run judge";
      await userEvent.click(screen.getByRole("button", { name }));
      expect(onRun.mock.calls).toStrictEqual([
        [
          failedGeneration ? { scope: "failed" } : { runOverride: choice },
          failedGeneration,
        ],
      ]);
    },
  );

  it("explains the refusal and retries with the chosen organization judge", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn();
    const orgJudge: ModelDefinition = {
      id: "claude-sonnet-4-5",
      name: "Claude Sonnet 4.5",
      provider: "anthropic",
      hosted: false,
      orgProvider: { providerKey: "anthropic", id: "orgprov_anthropic" },
      judgeEligible: true,
    };
    render(
      <GoalCompletionCard
        {...baseProps}
        onRun={onRun}
        requireOrgKeys
        failedGeneration
        run={makeRun({
          goalCompletionStatus: "failed",
          goalCompletionErrorCode: "org_keys_required",
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: {
              goalCompletion: {
                enabled: true,
                judgeModel: "anthropic/claude-sonnet-4.5",
                judgeSelection: {
                  modelId: "anthropic/claude-sonnet-4.5",
                  source: "org",
                  connectionRef: { kind: "orgProvider", id: "orgprov_anthropic" },
                  nativeModelId: "claude-sonnet-4-5",
                  fallback: { provider: "none", model: "none" },
                },
              },
            },
          },
          judgeConfigOverride: {
            goalCompletion: { judgeModel: "anthropic/claude-haiku-4.5" },
          },
        })}
        availableModels={[hosted, orgJudge]}
      />,
    );
    expect(screen.getByText(/Choose one above to grade this run/)).toBeVisible();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Judge model" }));
    await user.click(screen.getByRole("option", { name: /Claude Sonnet 4.5/ }));
    await user.click(screen.getByRole("button", { name: "Regrade all" }));
    expect(onRun).toHaveBeenCalledOnce();
    expect(onRun).toHaveBeenCalledWith(
      {
        runOverride: {
          judgeModel: "anthropic/claude-sonnet-4.5",
          judgeSelection: expect.objectContaining({
            source: "org",
            connectionRef: { kind: "orgProvider", id: "orgprov_anthropic" },
          }),
        },
      },
      true,
    );
  });

  it("shows a replacement request error instead of the saved refusal guidance", () => {
    const error = "The judge request failed. Try again.";
    render(
      <GoalCompletionCard
        {...baseProps}
        requireOrgKeys
        failedGeneration
        error={error}
        run={makeRun({
          goalCompletionStatus: "failed",
          goalCompletionErrorCode: "org_keys_required",
        })}
      />,
    );
    expect(screen.getByText(error)).toBeVisible();
    expect(screen.queryByText(/Grading needs an organization judge model/)).toBeNull();
  });

  it.each([
    ["org_keys_required", true],
    ["judge_job_cap_reached", true],
    ["judge_job_cap_reached", false],
  ] as const)(
    "requires a new run for a finalized required judge: %s, org keys: %s",
    (errorCode, requireOrgKeys) => {
      const onEditJudge = vi.fn();
      render(
        <GoalCompletionCard
          {...baseProps}
          requireOrgKeys={requireOrgKeys}
          failedGeneration
          onEditJudge={onEditJudge}
          run={makeRun({
            goalCompletionStatus: "failed",
            goalCompletionErrorCode: errorCode,
            configSnapshot: {
              tests: [],
              environment: { servers: [] },
              judgeConfig: { goalCompletion: { role: "required" } },
            },
          })}
        />,
      );
      expect(screen.getByText(/then start a new run/)).toBeVisible();
      if (errorCode === "judge_job_cap_reached") {
        expect(screen.getByText(/smaller judge model in suite settings/)).toBeVisible();
      }
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Judge model" })).toBeNull();
      screen.getByRole("button", { name: "Open suite settings" }).click();
      expect(onEditJudge).toHaveBeenCalledOnce();
    },
  );

  it("shows the suite judge's effort; running it unchanged sends no override", async () => {
    const judge: ModelDefinition = {
      id: "anthropic/claude-haiku-4.5",
      name: "Claude Haiku 4.5",
      provider: "anthropic",
      hosted: true,
      supportedReasoningEfforts: ["low", "high"],
    };
    const onRun = vi.fn();
    render(
      <GoalCompletionCard
        {...baseProps}
        availableModels={[judge]}
        run={makeRun({
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: {
              goalCompletion: {
                enabled: true,
                judgeModel: "anthropic/claude-haiku-4.5",
                judgeSelection: {
                  modelId: "anthropic/claude-haiku-4.5",
                  source: "hosted",
                  fallback: { provider: "none", model: "none" },
                  settings: { reasoningEffort: "high" },
                },
              },
            },
          },
        })}
        onRun={onRun}
      />,
    );
    const chip = screen.getByTestId("effort-control-trigger");
    expect(chip).toHaveTextContent("High");
    expect(chip).not.toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /Run judge/i }));
    expect(onRun.mock.calls[0][0].runOverride).toBeUndefined();
  });

  it("sends the judge's selection when only the effort changes for this run", async () => {
    const judge: ModelDefinition = {
      id: "anthropic/claude-haiku-4.5",
      name: "Claude Haiku 4.5",
      provider: "anthropic",
      hosted: true,
      supportedReasoningEfforts: ["low", "high"],
    };
    const onRun = vi.fn();
    render(
      <GoalCompletionCard
        {...baseProps}
        availableModels={[judge]}
        run={makeRun({
          configSnapshot: {
            tests: [],
            environment: { servers: [] },
            judgeConfig: {
              goalCompletion: {
                enabled: true,
                judgeModel: "anthropic/claude-haiku-4.5",
                judgeSelection: {
                  modelId: "anthropic/claude-haiku-4.5",
                  source: "hosted",
                  fallback: { provider: "none", model: "none" },
                  settings: { reasoningEffort: "high" },
                },
              },
            },
          },
        })}
        onRun={onRun}
      />,
    );
    await userEvent.click(screen.getByTestId("effort-control-trigger"));
    await pickEffort("Low");
    await userEvent.click(screen.getByRole("button", { name: /Run judge/i }));
    expect(onRun.mock.calls.at(-1)![0].runOverride).toEqual({
      judgeModel: "anthropic/claude-haiku-4.5",
      judgeSelection: {
        modelId: "anthropic/claude-haiku-4.5",
        source: "hosted",
        fallback: { provider: "none", model: "none" },
        settings: { reasoningEffort: "low" },
      },
    });
  });
});
