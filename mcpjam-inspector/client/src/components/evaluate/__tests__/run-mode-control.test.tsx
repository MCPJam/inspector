import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TestStep } from "@/shared/steps";
import type { EvalCase, EvalSuite } from "../../evals/types";
import { SuiteRunReview } from "../suite-run-review";
import { frozenAvailability, frozenRefusal } from "../run-mode-control";
import { useCaseLaunches } from "../case-workspace/pending-case-launches";

const flags = vi.hoisted(() => ({ recordedCases: true }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "eval-recorded-cases" ? flags.recordedCases : false,
}));
vi.mock("sonner", () => ({ toast: { loading: vi.fn(), error: vi.fn() } }));

const recorded: TestStep[] = [
  {
    id: "p1",
    kind: "prompt",
    prompt: "Book LA2045",
    recordedToolCalls: [
      { serverName: "flights", toolName: "book_flight", arguments: {} },
    ],
  },
];
const withAgent: TestStep[] = [
  ...recorded,
  { id: "g1", kind: "agent", instruction: "Pick the cheapest flight" },
];
const unrecorded: TestStep[] = [{ id: "p1", kind: "prompt", prompt: "Hi" }];
const caseOf = (id: string, steps: TestStep[]) =>
  ({ _id: id, runs: 1, models: [], steps }) as unknown as EvalCase;
const suite = {
  _id: "suite",
  name: "Flights",
  environment: { servers: [] },
  environmentIds: ["env-1"],
} as EvalSuite;
const environments = [{ environmentId: "env-1", hostId: "claude", modelId: "sonnet" }];
const names = new Map([["claude", "Claude"]]);

function renderSheet(cases: EvalCase[], onStart = vi.fn(), caseTitle?: string) {
  render(
    <SuiteRunReview
      suite={suite}
      cases={cases}
      caseTitle={caseTitle}
      initialIterations={1}
      environments={environments}
      hostNamesById={names}
      onStart={onStart}
      onClose={vi.fn()}
    />,
  );
  return onStart;
}

beforeEach(() => {
  flags.recordedCases = true;
  localStorage.clear();
  useCaseLaunches.setState({ launches: [] });
});

describe("frozen availability", () => {
  it("refuses what the runner refuses", () => {
    expect(frozenRefusal({ steps: recorded })).toBeNull();
    expect(frozenRefusal({ steps: withAgent })).toBe("agent");
    expect(frozenRefusal({ steps: unrecorded })).toBe("nothing");
    expect(
      frozenRefusal({
        steps: [{ id: "t", kind: "toolCall", serverName: "s", toolName: "t", arguments: {} }],
      }),
    ).toBeNull();
  });

  it("blocks Frozen when no case can run it, and notes the ones it skips", () => {
    expect(frozenAvailability([{ steps: withAgent }])).toEqual({
      blocked: "Agent steps need the model, so they can't be replayed.",
      note: null,
    });
    expect(frozenAvailability([{ steps: unrecorded }]).blocked).toBe(
      "Add a tool call step or record a run with tool calls to use Frozen.",
    );
    expect(
      frozenAvailability([{ steps: withAgent }, { steps: unrecorded }]).blocked,
    ).toBe("These cases have Agent steps or lack tool calls to replay.");
    expect(
      frozenAvailability([{ steps: recorded }, { steps: withAgent }]),
    ).toEqual({
      blocked: null,
      note: "1 of 2 cases won't replay, because of an agent step or no recorded tool calls.",
    });
  });
});

describe("Run mode in Set up run", () => {
  it("starts live without naming a mode", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([caseOf("one", recorded)]);
    expect(screen.getByRole("radio", { name: /^Live/ })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(onStart.mock.calls[0]![1]).not.toHaveProperty("mode");
  });

  it("sends frozen for a suite run when chosen", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([caseOf("one", recorded)]);
    await user.click(screen.getByRole("radio", { name: /^Frozen/ }));
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(onStart).toHaveBeenCalledWith(expect.anything(), {
      iterationOverride: 1,
      throwOnFailure: true,
      mode: "frozen",
    });
  });

  it("sends frozen for a case run when chosen", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([caseOf("one", recorded)], vi.fn(), "Book");
    await user.click(screen.getByRole("radio", { name: /^Frozen/ }));
    await user.click(screen.getByRole("button", { name: "Run test case" }));
    expect(onStart).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: "frozen", caseLaunchId: expect.any(String) }),
    );
  });

  it("says why a case with an agent step can't run frozen", () => {
    renderSheet([caseOf("one", withAgent)], vi.fn(), "Pick");
    expect(screen.getByRole("radio", { name: /^Frozen/ })).toBeDisabled();
    expect(
      screen.getByText("Agent steps need the model, so they can't be replayed."),
    ).toBeTruthy();
  });

  it("is hidden without the flag", () => {
    flags.recordedCases = false;
    renderSheet([caseOf("one", recorded)]);
    expect(screen.queryByRole("radiogroup", { name: "Run mode" })).toBeNull();
  });
});
