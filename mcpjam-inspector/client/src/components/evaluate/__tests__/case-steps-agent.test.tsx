import { useMemo, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentStep, TestStep } from "@/shared/steps";
import { getStepsBlockReason } from "@/components/evals/test-template-editor";
import { buildCaseScorecard } from "../case-scorecard/case-scorecard-model";
import {
  CaseStepsEditor,
  type CaseStepsDraft,
} from "../case-steps/case-steps-editor";

const flags = vi.hoisted(() => ({ recordedCases: true }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "eval-recorded-cases" ? flags.recordedCases : false,
}));

const prompt: TestStep = { id: "p1", kind: "prompt", prompt: "Book a flight" };
const agent: AgentStep = {
  id: "g1",
  kind: "agent",
  instruction: "Pick the cheapest flight",
};

function Harness({
  steps,
  onChange,
}: {
  steps: TestStep[];
  onChange?: (draft: CaseStepsDraft) => void;
}) {
  const [draft, setDraft] = useState<CaseStepsDraft>({
    title: "Book",
    runs: 1,
    steps,
    expectedOutput: "",
    toolsChoice: "unset",
    stashedTools: [],
  });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const card = useMemo(
    () =>
      buildCaseScorecard({
        steps: draft.steps,
        toolsChoice: draft.toolsChoice,
        kind: draft.kind,
        matchOptions: draft.matchOptions,
        predicates: draft.predicates,
        suiteDefaultPredicates: [],
        expectedOutput: draft.expectedOutput,
        numbering: "action",
      }),
    [draft],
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
      suite={{ name: "Flights", defaultPredicates: [], servers: ["flights"] }}
      availableTools={[{ name: "search_flights" }]}
      readOnly={false}
      openKey={openKey}
      onOpenKeyChange={setOpenKey}
      onOpenSuiteSettings={() => {}}
    />
  );
}

const lastSteps = (onChange: ReturnType<typeof vi.fn>) =>
  (onChange.mock.lastCall![0] as CaseStepsDraft).steps;

beforeEach(() => {
  flags.recordedCases = true;
});

describe("Agent step card", () => {
  it("edits the instruction and budgets on the step", () => {
    const onChange = vi.fn();
    render(<Harness steps={[prompt, agent]} onChange={onChange} />);
    expect(screen.getByRole("heading", { name: "Agent step" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Agent instruction"), {
      target: { value: "Pick the earliest flight" },
    });
    expect(lastSteps(onChange)[1]).toMatchObject({
      instruction: "Pick the earliest flight",
    });
    fireEvent.change(screen.getByLabelText("Max actions"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Time limit (seconds)"), {
      target: { value: "90" },
    });
    expect(lastSteps(onChange)[1]).toMatchObject({
      maxActions: 5,
      timeoutMs: 90_000,
    });
  });

  it("shows the default budgets and refuses one out of range beside its field", () => {
    render(<Harness steps={[prompt, agent]} />);
    expect(screen.getByLabelText("Max actions")).toHaveAttribute(
      "placeholder",
      "Default 10",
    );
    expect(screen.getByLabelText("Time limit (seconds)")).toHaveAttribute(
      "placeholder",
      "Default 60",
    );
    fireEvent.change(screen.getByLabelText("Max actions"), {
      target: { value: "25" },
    });
    expect(screen.getByLabelText("Max actions")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a whole number from 1 to 20.",
    );
  });

  it("keeps approvals off until the author turns them on, and says what each allows", () => {
    const onChange = vi.fn();
    render(<Harness steps={[prompt, agent]} onChange={onChange} />);
    const toggle = screen.getByRole("switch", {
      name: "Let the agent approve tool calls",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText("Calls that no approval rule covers are denied."),
    ).toBeTruthy();
    fireEvent.click(toggle);
    expect(lastSteps(onChange)[1]).toMatchObject({ canApprove: true });
    expect(
      screen.getByText(
        "The agent approves or denies calls that no approval rule covers.",
      ),
    ).toBeTruthy();
    fireEvent.click(toggle);
    expect("canApprove" in lastSteps(onChange)[1]!).toBe(false);
  });

  it("blocks run and save until the instruction is written", () => {
    expect(
      getStepsBlockReason([prompt, { ...agent, instruction: "" }]),
    ).toBe("Write what the agent should do in the agent step.");
    expect(getStepsBlockReason([agent])).toBeNull();
  });
});

describe("Adding recorded-case steps and checks", () => {
  const openAdd = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      screen.getByRole("button", { name: "Add actions or assertions" }),
    );
    return screen.findByRole("dialog");
  };

  it("adds an Agent step after the last step", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness steps={[prompt]} onChange={onChange} />);
    const drawer = await openAdd(user);
    await user.click(within(drawer).getByTestId("add-step-item-agent"));
    expect(lastSteps(onChange)).toEqual([
      prompt,
      expect.objectContaining({ kind: "agent", instruction: "" }),
    ]);
    expect(screen.getByLabelText("Agent instruction")).toBeTruthy();
  });

  it("adds an approval check after the run and edits it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness steps={[prompt]} onChange={onChange} />);
    const drawer = await openAdd(user);
    expect(within(drawer).getByTestId("add-step-item-check:serverAsked")).toBeTruthy();
    await user.click(
      within(drawer).getByTestId("add-step-item-check:approvalDecided"),
    );
    const added = onChange.mock.lastCall![0] as CaseStepsDraft;
    expect(added.predicates?.list).toEqual([
      { type: "approvalDecided", toolName: "", decision: "approved" },
    ]);
    fireEvent.change(await screen.findByLabelText("Tool"), {
      target: { value: "book_flight" },
    });
    await user.click(screen.getByRole("button", { name: "Denied" }));
    expect(
      (onChange.mock.lastCall![0] as CaseStepsDraft).predicates?.list,
    ).toEqual([
      { type: "approvalDecided", toolName: "book_flight", decision: "denied" },
    ]);
  });

  it("offers neither without the flag", async () => {
    flags.recordedCases = false;
    const user = userEvent.setup();
    render(<Harness steps={[prompt]} />);
    const drawer = await openAdd(user);
    expect(within(drawer).queryByTestId("add-step-item-agent")).toBeNull();
    expect(
      within(drawer).queryByTestId("add-step-item-check:serverAsked"),
    ).toBeNull();
    expect(
      within(drawer).queryByTestId("add-step-item-check:approvalDecided"),
    ).toBeNull();
    expect(within(drawer).getByTestId("add-step-item-interact")).toBeTruthy();
  });
});
