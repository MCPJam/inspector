import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ScenarioEditor } from "../scenario-editor";
import type { Revision } from "../authoring-api";

const save = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useMutation: () => save }));
vi.mock("@/components/evals/step-list-editor", () => ({
  StepListEditor: () => <div>Existing step editor</div>,
}));
const goal = {
  _id: "goal-1",
  personaRefId: "persona-1",
  goal: "Find an accessible hotel",
};
const original = {
  _id: "r1",
  scenarioId: "s1",
  journeyId: goal._id,
  revision: 1,
  goalCompletion: { role: "required", threshold: 0.8 },
  persona: { name: "Jules" },
  goal: { goal: goal.goal },
  content: {
    caseDefinition: {
      title: "Hotel search",
      steps: [{ id: "p1", kind: "prompt", prompt: "Show accessible hotels" }],
      rubric: [
        {
          id: "criterion",
          label: "Retain this criterion",
          predicate: { type: "responseContains", needle: "hotel" },
        },
      ],
    },
    userPlan: "Private instructions",
    continueSimulation: false,
  },
} satisfies Revision;
beforeEach(() => {
  save.mockReset();
});

it("saves a new immutable revision, preserves non-editor fields and never launches", async () => {
  save.mockResolvedValue({ scenarioId: "s1", revisionId: "r2", revision: 2 });
  const onSaved = vi.fn();
  render(
    <ScenarioEditor
      projectId="project"
      goal={goal}
      revision={original}
      personaName="Jules"
      onBack={vi.fn()}
      onSaved={onSaved}
    />,
  );
  expect(
    screen.getByText("Advanced settings").closest("details"),
  ).not.toHaveAttribute("open");
  expect(screen.getByRole("button", { name: "Run journey" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Hotel search, revised" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("r2"));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "project",
      journeyId: goal._id,
      scenarioId: "s1",
      expectedHeadRevision: 1,
      goalCompletion: original.goalCompletion,
      content: {
        ...original.content,
        caseDefinition: {
          ...original.content.caseDefinition,
          title: "Hotel search, revised",
        },
      },
    }),
  );
  expect(original.content.caseDefinition.title).toBe("Hotel search");
  expect(screen.getByRole("status")).toHaveTextContent("revision 2");
  expect(save).toHaveBeenCalledTimes(1);
});

it("retries an uncertain save with the same key and preserves drafts on conflict", async () => {
  save.mockRejectedValue(
    Object.assign(
      new Error(
        "[CONVEX M(testSuites:saveEvalScenarioRevision)] [Request ID: synthetic] Server Error\nUncaught ConvexError: Scenario changed.\n at handler (convex/lib/example.ts:1:1)",
      ),
      {
        data: "Scenario changed. Reload the latest revision before saving.",
      },
    ),
  );
  render(
    <ScenarioEditor
      projectId="project"
      goal={goal}
      revision={original}
      personaName="Jules"
      onBack={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Keep my draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Journey changed. Copy your draft",
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent(
    /CONVEX|Convex|Request ID|example.ts|Scenario/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  expect(screen.getByLabelText("Journey name")).toHaveValue("Keep my draft");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save journey" }),
    ).not.toBeDisabled(),
  );
  fireEvent.change(screen.getByLabelText("Journey name"), {
    target: { value: "Changed draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save journey" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(save.mock.calls[2][0].idempotencyKey).not.toBe(
    save.mock.calls[0][0].idempotencyKey,
  );
});
