import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TestStep } from "@/shared/steps";
import type { EvalCase, EvalSuite } from "../../evals/types";
import { SuiteRunReview } from "../suite-run-review";
import { canReplayToolCalls } from "../tool-call-replay";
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

describe("tool call replay eligibility", () => {
  it("refuses what the runner refuses", () => {
    expect(canReplayToolCalls({ steps: recorded })).toBe(true);
    expect(canReplayToolCalls({ steps: withAgent })).toBe(false);
    expect(canReplayToolCalls({ steps: unrecorded })).toBe(false);
    expect(
      canReplayToolCalls({
        steps: [{ id: "t", kind: "toolCall", serverName: "s", toolName: "t", arguments: {} }],
      }),
    ).toBe(true);
  });
});

describe("Replay tool calls in Set up run", () => {
  it("starts live without naming a mode", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([caseOf("one", recorded)]);
    expect(screen.queryByRole("radiogroup", { name: "Run mode" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start run" }));
    expect(onStart.mock.calls[0]![1]).not.toHaveProperty("mode");
  });

  it("warns about cases that need a model before starting a mixed suite replay", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([
      caseOf("one", recorded),
      caseOf("two", withAgent),
    ]);
    const replay = screen.getByRole("button", { name: "Replay tool calls" });
    const guidance =
      "1 of 2 cases requires a prompt, so a tool call only run will fail this case.";
    expect(screen.getByText(guidance)).toBeVisible();
    expect(replay).toHaveAccessibleDescription(guidance);
    await user.click(replay);
    expect(onStart).toHaveBeenCalledWith(expect.anything(), {
      iterationOverride: 1,
      throwOnFailure: true,
      mode: "frozen",
    });
  });

  it("keeps mode: frozen when clicking Try again after a 429 throttle on Replay tool calls", async () => {
    const user = userEvent.setup();
    const onStart = vi
      .fn()
      .mockRejectedValueOnce({
        code: "mcpjam_rate_limit",
        status: 429,
        retryAfterMs: 10,
        message: "Too many requests. Try again in 10ms.",
      })
      .mockResolvedValueOnce(undefined);
    renderSheet([caseOf("one", recorded)], onStart);

    await user.click(screen.getByRole("button", { name: "Replay tool calls" }));
    expect(onStart).toHaveBeenNthCalledWith(1, expect.anything(), {
      iterationOverride: 1,
      throwOnFailure: true,
      mode: "frozen",
    });

    const retryButton = await screen.findByRole("button", {
      name: /^Try again$/i,
    });
    await user.click(retryButton);
    expect(onStart).toHaveBeenNthCalledWith(2, expect.anything(), {
      iterationOverride: 1,
      throwOnFailure: true,
      mode: "frozen",
    });
  });

  it("counts every case that needs a model", () => {
    renderSheet([
      caseOf("one", recorded),
      caseOf("two", withAgent),
      caseOf("three", unrecorded),
    ]);
    expect(
      screen.getByText(
        "2 of 3 cases require a prompt, so a tool call only run will fail these cases.",
      ),
    ).toBeVisible();
  });

  it("starts a case replay directly", async () => {
    const user = userEvent.setup();
    const onStart = renderSheet([caseOf("one", recorded)], vi.fn(), "Book");
    const replay = screen.getByRole("button", { name: "Replay tool calls" });
    expect(screen.queryByText(/a tool call only run/)).not.toBeInTheDocument();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(replay);
    const guidance = "Run the same calls without the model.";
    expect(await screen.findByRole("tooltip")).toHaveTextContent(guidance);
    expect(replay).toHaveAccessibleDescription(guidance);
    await user.click(replay);
    expect(onStart).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: "frozen", caseLaunchId: expect.any(String) }),
    );
  });

  it("offers only the normal run for a case with an agent step", () => {
    renderSheet([caseOf("one", withAgent)], vi.fn(), "Pick");
    expect(screen.getByRole("button", { name: "Run test case" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Replay tool calls" }),
    ).not.toBeInTheDocument();
  });

  it("is hidden without the flag", () => {
    flags.recordedCases = false;
    renderSheet([caseOf("one", recorded)]);
    expect(
      screen.queryByRole("button", { name: "Replay tool calls" }),
    ).not.toBeInTheDocument();
  });
});
