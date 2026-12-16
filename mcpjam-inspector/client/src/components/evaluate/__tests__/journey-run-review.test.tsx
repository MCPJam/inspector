import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { EvalSuite } from "@/components/evals/types";
import { journeyRunSelection } from "@/lib/evals/journey-run-selection";
import { JourneyRunReview } from "../journey-run-review";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  quote: vi.fn(),
}));
vi.mock("@/components/evals/use-eval-handlers", () => ({
  useJourneyRunLaunch: () => mocks.start,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [
    { environmentId: "env-a", name: "Standalone sandbox", revision: 2 },
    { environmentId: "env-b", name: "Other environment", revision: 1 },
  ],
}));
vi.mock("@/lib/apis/mode-client", () => ({
  isHostedMode: () => true,
}));
vi.mock("@/hooks/use-run-cost-estimate", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-run-cost-estimate")>(),
  useJourneyRunCostEstimate: mocks.quote,
}));

const suite = {
  _id: "suite-1",
  name: "Checkout",
  environment: { servers: [] },
  environmentIds: ["env-a"],
} as EvalSuite;
const selection = journeyRunSelection("suite-1", "env-a", "case-1", "r1");
const props = {
  projectId: "project-1",
  suite,
  caseId: "case-1",
  revisionId: "r1",
  revision: 1,
  pinned: true,
  onBack: vi.fn(),
  onStartingChange: vi.fn(),
};
const quote = {
  status: "ready",
  estimate: {
    credits: 12,
    confidence: "heuristic",
    coverage: "full",
    journeyCapability: {
      available: true,
      mockId: "mock-1",
      mockVersion: 1,
      goalCompletion: { role: "required", threshold: 0.8 },
    },
  },
  error: null,
};
async function chooseTarget() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Environment" }));
  expect(screen.queryByRole("option", { name: "Other environment" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Standalone sandbox" }));
}

beforeEach(() => {
  mocks.start.mockReset();
  mocks.quote.mockImplementation((current) =>
    current ? quote : { status: "idle", error: null, estimate: null },
  );
});

it("shows the quote before Run and submits the same selection once", async () => {
  render(<JourneyRunReview {...props} />);
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  await chooseTarget();
  expect(screen.getByText("Revision 1")).toBeVisible();
  expect(screen.getByText(/Required · 80% threshold/)).toBeVisible();
  expect(screen.getByText(/12 credits/)).toBeVisible();
  expect(screen.getByText(/can write to its isolated mock/)).toBeVisible();
  expect(mocks.quote.mock.lastCall?.[0]).toEqual(selection);
  expect(mocks.start).not.toHaveBeenCalled();

  let finish: (() => void) | undefined;
  mocks.start.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const run = screen.getByRole("button", { name: "Run" });
  fireEvent.click(run);
  fireEvent.click(run);
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(selection, expect.any(String));
  await act(async () => finish?.());
});

it("clears eligibility when the pin changes during review", async () => {
  const { rerender } = render(<JourneyRunReview {...props} />);
  await chooseTarget();
  rerender(<JourneyRunReview {...props} pinned={false} />);
  expect(mocks.quote.mock.lastCall?.[0]).toBeNull();
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  expect(screen.getByText(/no longer uses the selected revision/)).toBeVisible();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("reviews the reference target from the estimate without launching it", async () => {
  mocks.quote.mockReturnValue({
    ...quote,
    estimate: {
      ...quote.estimate,
      journeyCapability: {
        available: true,
        reference: { serverId: "saved-reference", version: "echo-add-v1" },
        goalCompletion: { role: "required", threshold: 0.8 },
      },
    },
  });
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  expect(screen.getByText("This run uses the saved Journey reference server.")).toBeVisible();
  expect(screen.queryByText(/can write to its isolated mock/)).toBeNull();
  expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
  expect(mocks.start).not.toHaveBeenCalled();
});
