import { useEffect, useMemo, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PredicateKind } from "@mcpjam/sdk/contract";
import type { Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";
import type { EvalJudgeConfig } from "@/components/evals/types";
import { buildCaseScorecard } from "../case-scorecard/case-scorecard-model";
import {
  CaseStepsEditor,
  type CaseStepsDraft,
} from "../case-steps/case-steps-editor";

const flags = vi.hoisted(() => ({ library: false, code: false }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (flag: string) =>
    (flag === "evaluator-library" && flags.library) ||
    (flag === "eval-code-evaluators" && flags.code),
}));
afterEach(() => {
  flags.library = false;
  flags.code = false;
});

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
  {
    id: "a2",
    kind: "assert",
    assertion: {
      type: "toolCalledWith",
      toolName: "create_view",
      args: { args: {} },
    },
  },
];

const judge = {
  goalCompletion: {
    enabled: true,
    autoRun: true,
    judgeModel: "openai/gpt-5.4-mini",
    threshold: 0.7,
    role: "advisory",
  },
} as unknown as EvalJudgeConfig;

const suiteDefaults: Predicate[] = [
  { type: "noToolErrors" },
  { type: "finalAssistantMessageNonEmpty" },
  { type: "tokenBudgetUnder", tokens: 250000, role: "advisory" } as Predicate,
];

const base = (over: Partial<CaseStepsDraft> = {}): CaseStepsDraft => ({
  title: "Sketch a two-node flow",
  runs: 1,
  steps: sketch,
  expectedOutput: "Composition: two boxes and an arrow.",
  toolsChoice: "tools",
  stashedTools: [],
  ...over,
});

function Harness({
  initial,
  onChange,
  onValidityChange,
  judgeConfig = judge,
  authorableKinds,
  checkPolicy,
  reload,
}: {
  initial: CaseStepsDraft;
  onChange?: (draft: CaseStepsDraft) => void;
  onValidityChange?: (invalid: boolean) => void;
  judgeConfig?: EvalJudgeConfig;
  authorableKinds?: PredicateKind[];
  checkPolicy?: boolean;
  /** A draft replaced from outside, like a generated draft's reload. */
  reload?: CaseStepsDraft;
}) {
  const [draft, setDraft] = useState(initial);
  useEffect(() => {
    if (reload) setDraft(reload);
  }, [reload]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const card = useMemo(
    () =>
      buildCaseScorecard({
        steps: draft.steps,
        toolsChoice: draft.toolsChoice,
        kind: draft.kind,
        matchOptions: draft.matchOptions,
        predicates: draft.predicates,
        suiteDefaultPredicates: suiteDefaults,
        expectedOutput: draft.expectedOutput,
        judgeConfigOverride: draft.judgeConfigOverride,
        suiteJudgeConfig: judgeConfig,
        numbering: "action",
      }),
    [draft, judgeConfig],
  );
  return (
    <CaseStepsEditor
      draft={draft}
      onDraftChange={(update) =>
        setDraft((current) => {
          const next = update(current);
          onChange?.(next);
          return next;
        })
      }
      card={card}
      suite={{
        name: "Excalidraw quickstart",
        judgeConfig,
        defaultPredicates: suiteDefaults,
        servers: ["excalidraw"],
        authorableKinds,
        checkPolicy,
      }}
      availableTools={[]}
      readOnly={false}
      openKey={openKey}
      onOpenKeyChange={setOpenKey}
      onOpenSuiteSettings={() => {}}
      onDraftValidityChange={onValidityChange}
    />
  );
}

const heading = (name: string) => screen.getByRole("heading", { name });
const markerOf = (name: string) =>
  heading(name).closest("section")!.querySelector("span.rounded-full")!
    .textContent;

describe("CaseStepsEditor structure", () => {
  it("nests the sketch case's assertions under step 1, then outcome 2 and after-run 3", () => {
    render(<Harness initial={base()} />);
    expect(markerOf("User prompt")).toBe("1");
    const group = screen.getByRole("group", {
      name: "Assertions after step 1",
    });
    expect(within(group).getByText("Assertions at this point")).toBeTruthy();
    expect(within(group).getAllByText("Tool was called with:")).toHaveLength(2);
    expect(markerOf("Expected outcome")).toBe("2");
    expect(markerOf("After-run evaluators")).toBe("3");
    expect(screen.getByLabelText("What does the user ask?")).toBeTruthy();
    expect(screen.getByText("Token budget under 250000")).toBeTruthy();
  });

  it("a gating tool assert reads the case's argument matching", () => {
    const withArgs: TestStep[] = [
      sketch[0],
      {
        id: "a1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "read_me",
          args: { args: { mode: "quick" } },
        },
      },
    ];
    render(
      <Harness
        initial={base({
          steps: withArgs,
          matchOptions: { argumentMatching: "exact" },
        })}
      />,
    );
    expect(screen.getByText("1 argument, exact match")).toBeTruthy();
  });

  it.each([
    ["an Interact step uses its view", "Step 2", "show_board"],
    ["a prompt leaves the view to pick", "Step 1", ""],
  ])("a widget check added after %s", async (_, after, view) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const interact: TestStep = {
      id: "i1",
      kind: "interact",
      toolName: "show_board",
      action: { kind: "key", key: "Enter" },
    };
    render(
      <Harness
        initial={base({ steps: [sketch[0]!, interact] })}
        onChange={onChange}
      />,
    );
    await user.click(
      screen.getByRole("button", {
        name: `Add assertion after ${after.toLowerCase()}`,
      }),
    );
    await user.click(await screen.findByText("Text visible"));
    const added = onChange.mock.lastCall![0].steps.find(
      (step: TestStep) => step.kind === "assert" && "kind" in step.assertion,
    );
    expect(added.assertion.toolName).toBe(view);
  });

  it("a blank draft has no assertions heading", () => {
    render(
      <Harness
        initial={base({
          steps: [{ id: "p1", kind: "prompt", prompt: "" }],
          expectedOutput: "",
          toolsChoice: "unset",
        })}
      />,
    );
    expect(screen.queryByText("Assertions at this point")).toBeNull();
    expect(markerOf("Expected outcome")).toBe("2");
  });

  it("a leading assert shows Before the first step", () => {
    render(
      <Harness
        initial={base({
          steps: [
            { id: "l1", kind: "assert", assertion: { type: "noToolErrors" } },
            ...sketch,
          ],
        })}
      />,
    );
    expect(heading("Before the first step")).toBeTruthy();
    expect(screen.getByText("Graded before anything runs.")).toBeTruthy();
  });

  it("Interact and Call tool steps use STEP_COPY and the follow-up label", () => {
    render(
      <Harness
        initial={base({
          steps: [
            ...sketch,
            {
              id: "i1",
              kind: "interact",
              toolName: "",
              action: { kind: "click", target: { testId: "" } },
            },
            { id: "p2", kind: "prompt", prompt: "" },
          ],
        })}
      />,
    );
    expect(heading("Interact")).toBeTruthy();
    expect(
      screen.getByText("MCPJam acts in the rendered view. No model."),
    ).toBeTruthy();
    expect(screen.getByText("Pick a view")).toBeTruthy();
    expect(screen.getByLabelText("Follow-up prompt")).toBeTruthy();
    expect(screen.getByLabelText("Options for step 2")).toBeTruthy();
  });
});

describe("CaseStepsEditor editing", () => {
  it("typing a prompt and an outcome updates the flat list and expectedOutput", () => {
    const onChange = vi.fn();
    render(<Harness initial={base()} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("What does the user ask?"), {
      target: { value: "Draw two boxes" },
    });
    expect(onChange.mock.lastCall![0].steps[0].prompt).toBe("Draw two boxes");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Expected outcome" }),
      {
        target: { value: "Two boxes" },
      },
    );
    expect(onChange.mock.lastCall![0].expectedOutput).toBe("Two boxes");
  });

  it("keeps an invalid assertion reported while editing the prompt and outcome", async () => {
    const user = userEvent.setup();
    const onValidityChange = vi.fn();
    render(<Harness initial={base()} onValidityChange={onValidityChange} />);
    await user.click(screen.getByRole("button", { name: /read_me/ }));
    await user.click(
      screen.getByRole("switch", { name: "Use raw JSON editor" }),
    );
    const args = screen.getByRole("textbox", { name: "Arguments" });
    fireEvent.change(args, { target: { value: '{"mode":' } });
    expect(onValidityChange).toHaveBeenLastCalledWith(true);
    onValidityChange.mockClear();

    const prompt = screen.getByRole("textbox", {
      name: "What does the user ask?",
    });
    const outcome = screen.getByRole("textbox", { name: "Expected outcome" });
    await user.type(prompt, " with labels");
    await user.type(outcome, " Include labels.");
    expect(prompt).toHaveValue("Sketch a tiny flow with labels");
    expect(outcome).toHaveValue(
      "Composition: two boxes and an arrow. Include labels.",
    );
    expect(args).toHaveValue('{"mode":');
    expect(onValidityChange).not.toHaveBeenCalled();

    fireEvent.change(args, { target: { value: '{"mode":"quick"}' } });
    expect(onValidityChange.mock.calls).toEqual([[false]]);
  });

  it("removing a step with assertions asks first and both choices give the right list", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const twoSteps = [
      ...sketch,
      { id: "p2", kind: "prompt", prompt: "And?" } as TestStep,
    ];
    render(
      <Harness
        initial={base({ steps: [twoSteps[3]!, ...sketch] })}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByLabelText("Options for step 2"));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(
      screen.getByText(
        "Its 2 assertions will move under step 1 and be graded after it instead.",
      ),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Remove step and its assertions" }),
    );
    expect(onChange.mock.lastCall![0].steps.map((s: TestStep) => s.id)).toEqual(
      ["p2"],
    );
  });

  it("a reload under the remove dialog closes it without removing anything", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const p2: TestStep = { id: "p2", kind: "prompt", prompt: "And?" };
    const initial = base({ steps: [p2, ...sketch] });
    const { rerender } = render(
      <Harness initial={initial} onChange={onChange} />,
    );
    await user.click(screen.getByLabelText("Options for step 2"));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    const added: TestStep = {
      id: "a3",
      kind: "assert",
      assertion: { type: "toolCalledWith", toolName: "export", args: {} },
    } as TestStep;
    rerender(
      <Harness
        initial={initial}
        onChange={onChange}
        reload={base({ steps: [p2, ...sketch, added] })}
      />,
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Move down swaps whole blocks", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const p2: TestStep = { id: "p2", kind: "prompt", prompt: "And?" };
    render(
      <Harness
        initial={base({ steps: [...sketch, p2] })}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByLabelText("Options for step 1"));
    await user.click(
      await screen.findByRole("menuitem", { name: "Move down" }),
    );
    expect(onChange.mock.lastCall![0].steps.map((s: TestStep) => s.id)).toEqual(
      ["p2", "p1", "a1", "a2"],
    );
  });
});

describe("After-run evaluators", () => {
  it("orders route, suite, case and offers the suite row menu", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={base({
          toolsChoice: "noTool",
          steps: [sketch[0]!],
          predicates: {
            mode: "extend",
            list: [{ type: "responseContains", needle: "End" }],
          },
        })}
      />,
    );
    const section = heading("After-run evaluators").closest("section")!;
    const labels = [...section.querySelectorAll("[data-case-step-toggle]")].map(
      (el) => el.textContent,
    );
    expect(labels[0]).toBe("No tools should be called");
    expect(labels.at(-1)).toContain("Response contains");
    await user.click(
      within(section).getByLabelText("Options for No tool errors"),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Edit in suite settings" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitem", {
        name: "Replace suite evaluators for this case",
      }),
    ).toBeTruthy();
  });

  it("replace mode shows the note and Apply suite evaluators too goes back to extend", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        initial={base({ predicates: { mode: "replace", list: [] } })}
        onChange={onChange}
      />,
    );
    expect(
      screen.getByText(
        /Suite evaluators are replaced for this case, so 3 are not applied\./,
      ),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Apply suite evaluators too" }),
    );
    expect(onChange.mock.lastCall![0].predicates.mode).toBe("extend");
  });

  it("judge off hides the hint and offers Edit in suite settings", () => {
    render(
      <Harness
        initial={base()}
        judgeConfig={
          { goalCompletion: { enabled: false } } as unknown as EvalJudgeConfig
        }
      />,
    );
    expect(screen.getByText("Judge is off for this suite.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit in suite settings" }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/The judge uses the expected outcome/),
    ).toBeNull();
  });

  it("the skip switch writes the case's judge opt-out", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={base()} onChange={onChange} />);
    expect(screen.getByText("Judge").parentElement).toHaveTextContent("Report only");
    await user.click(screen.getByLabelText("Skip the judge for this case"));
    expect(onChange.mock.lastCall![0].judgeConfigOverride).toEqual({
      goalCompletion: { enabled: false },
    });
  });
});

describe("CaseStepsEditor review fixes", () => {
  const call: TestStep = {
    id: "t1",
    kind: "toolCall",
    serverName: "excalidraw",
    toolName: "create_view",
    arguments: {},
  };

  it("offers Remove on a lone step that can be removed", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={base({ steps: [call] })} onChange={onChange} />);
    await user.click(screen.getByLabelText("Options for step 1"));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(onChange.mock.lastCall![0].steps).toEqual([]);
  });

  it("keeps the menu off a lone prompt, which can't be removed", () => {
    render(<Harness initial={base({ steps: [sketch[0]!] })} />);
    expect(screen.queryByLabelText("Options for step 1")).toBeNull();
  });

  it("offers only the assertion kinds the deployment accepts", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={base({ steps: [sketch[0]!] })}
        authorableKinds={["noToolErrors"]}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Add assertion after step 1" }),
    );
    expect(
      await screen.findByRole("button", { name: /^No tool errors/ }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: /^Response contains/ }),
    ).toBeDisabled();
  });

  it("a blocking tool check sets the case's argument matching", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const withArgs: TestStep = {
      id: "a1",
      kind: "assert",
      assertion: {
        type: "toolCalledWith",
        toolName: "read_me",
        args: { args: { mode: "quick" } },
      },
    };
    render(
      <Harness
        initial={base({ steps: [sketch[0]!, withArgs] })}
        onChange={onChange}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: /read_me/, expanded: false }),
    );
    expect(
      screen.getByText(
        "Argument matching applies to every blocking tool check in this case.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Exact" }));
    const next = onChange.mock.lastCall![0];
    expect(next.matchOptions).toEqual({ argumentMatching: "exact" });
    expect(next.steps[1].assertion.args.argumentMatching).toBeUndefined();
  });
});

describe("Case evaluator library", () => {
  it("opens the shared catalog and keeps action insertion separate", async () => {
    flags.library = true;
    flags.code = true;
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={base({ steps: [] })} onChange={onChange} />);

    const addEvaluator = screen.getByRole("button", { name: "Add evaluator", exact: true });
    await user.click(addEvaluator);
    const library = within(await screen.findByRole("dialog", { name: "Evaluator library" }));
    expect(library.getByRole("group", { name: "Evaluator categories" })).toBeVisible();
    expect(library.getByRole("button", { name: "Assertions" })).toBeEnabled();
    expect(library.getByRole("button", { name: "Decision questions" })).toBeDisabled();
    expect(library.getByRole("button", { name: "Judge prompt" })).toBeDisabled();
    expect(library.getByRole("button", { name: "Code" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(addEvaluator).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Add action", exact: true }));
    const actions = within(await screen.findByRole("dialog", { name: "Add an action" }));
    expect(actions.queryByTestId("add-step-item-check:noToolErrors")).toBeNull();
    await user.click(actions.getByTestId("add-step-item-prompt"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        steps: [expect.objectContaining({ kind: "prompt", prompt: "" })],
      }),
    );
  });

  it("configures assertions inside the modal and saves them at the scoped placement", async () => {
    flags.library = true;
    const user = userEvent.setup();
    const onChange = vi.fn();
    const followUp = {
      id: "p2",
      kind: "prompt",
      prompt: "Now finish.",
    } satisfies TestStep;
    render(
      <Harness
        initial={base({ steps: [sketch[0]!, followUp] })}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Add evaluator after step 1" }));
    const step = within(await screen.findByRole("dialog", { name: "Assertions" }));
    expect(step.queryByTestId("add-step-item-route:noTools")).toBeNull();
    await user.click(step.getByTestId("add-step-item-check:responseContains"));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(step.getByRole("button", { name: "Add assertion", exact: true }));
    expect(onChange).not.toHaveBeenCalled();
    await user.type(step.getByRole("textbox", { name: "Text" }), "hello");
    await user.click(step.getByRole("button", { name: "Add assertion", exact: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange.mock.lastCall?.[0].steps).toEqual([
      sketch[0],
      expect.objectContaining({
        kind: "assert",
        assertion: expect.objectContaining({ type: "responseContains", needle: "hello" }),
      }),
      followUp,
    ]);

    await user.click(screen.getByRole("button", { name: "Add evaluator after the run" }));
    const afterRun = within(await screen.findByRole("dialog", { name: "Assertions" }));
    expect(afterRun.queryByTestId("add-step-item-check:responseContains")).toBeNull();
    await user.click(afterRun.getByTestId("add-step-item-route:noTools"));
    expect(onChange).toHaveBeenCalledTimes(1);
    await user.click(afterRun.getByRole("button", { name: "Add assertion", exact: true }));
    expect(onChange.mock.lastCall?.[0].toolsChoice).toBe("noTool");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("adds checks after the final prompt from the primary evaluator button", async () => {
    flags.library = true;
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={base()} onChange={onChange} />);

    const promptChecks = screen.getByRole("group", {
      name: "Assertions after step 1",
    });
    expect(
      within(promptChecks).getAllByText("Tool was called with:"),
    ).toHaveLength(2);
    expect(
      within(promptChecks).queryByRole("button", { name: /add evaluator/i }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Add evaluator", exact: true }),
    );
    const library = within(
      await screen.findByRole("dialog", { name: "Evaluator library" }),
    );
    await user.click(library.getByRole("button", { name: "Assertions" }));
    const assertions = within(
      await screen.findByRole("dialog", { name: "Assertions" }),
    );
    await user.click(
      assertions.getByTestId("add-step-item-check:responseContains"),
    );
    await user.type(assertions.getByRole("textbox", { name: "Text" }), "hello");
    await user.click(assertions.getByRole("button", { name: "Back to assertions" }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(assertions.getByTestId("add-step-item-check:responseContains"));
    await user.type(assertions.getByRole("textbox", { name: "Text" }), "final");
    await user.click(assertions.getByRole("button", { name: "Add assertion", exact: true }));
    expect(onChange.mock.lastCall?.[0].steps).toEqual([
      ...sketch,
      expect.objectContaining({
        kind: "assert",
        assertion: expect.objectContaining({ type: "responseContains", needle: "final" }),
      }),
    ]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("applies exact order to existing tool expectations without duplicating them", async () => {
    flags.library = true;
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={base()} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: "Add evaluator after the run" }));
    const modal = within(await screen.findByRole("dialog", { name: "Assertions" }));
    await user.click(modal.getByTestId("add-step-item-route:exactOrder"));
    await user.click(modal.getByRole("button", { name: "Add assertion" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "regression", steps: sketch }),
    );
    expect(
      screen.getByRole("button", { name: /^tools must be called in this exact order/i }),
    ).toHaveTextContent(/read_me.*create_view/);
  });

  it("adds the first exact-order expectation only after valid arguments are submitted", async () => {
    flags.library = true;
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        initial={base({ steps: [sketch[0]!] })}
        onChange={onChange}
        checkPolicy
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Add evaluator after the run" }),
    );
    const modal = within(await screen.findByRole("dialog", { name: "Assertions" }));
    await user.click(modal.getByTestId("add-step-item-route:exactOrder"));
    expect(
      modal.queryByRole("group", { name: "If this assertion misses" }),
    ).not.toBeInTheDocument();
    fireEvent.change(modal.getByPlaceholderText("Tool name"), {
      target: { value: "read_me" },
    });
    await user.click(modal.getByRole("button", { name: "Exact" }));
    await user.click(modal.getByRole("switch", { name: "Use raw JSON editor" }));
    const argumentsInput = modal.getByRole("textbox", { name: "Arguments" });
    const submit = modal.getByRole("button", { name: "Add assertion", exact: true });
    fireEvent.change(argumentsInput, { target: { value: "{" } });
    expect(await modal.findByRole("textbox", { name: "Arguments" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await waitFor(() => expect(submit).toBeDisabled());
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(argumentsInput, { target: { value: '{"mode":"quick"}' } });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: "regression",
        matchOptions: expect.objectContaining({ argumentMatching: "exact" }),
        steps: [
          sketch[0],
          expect.objectContaining({
            kind: "assert",
            assertion: expect.objectContaining({
              type: "toolCalledWith",
              toolName: "read_me",
              args: expect.objectContaining({ args: { mode: "quick" } }),
            }),
          }),
        ],
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /^tools must be called in this exact order/i,
      }),
    ).toHaveTextContent("read_me");
  });
});
