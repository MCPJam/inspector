import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { EvalSuite } from "@/components/evals/types";
import type { TestStep } from "@/shared/steps";
import type { ComponentProps } from "react";
import type { Predicate } from "@/shared/eval-matching";
import { journeyRunSelection, saveJourneyRunAttempt } from "@/lib/evals/journey-run-selection";
import { JourneyRunReview } from "../journey-run-review";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  recover: vi.fn(),
  quote: vi.fn(),
  accounts: vi.fn(),
  request: vi.fn(),
  decide: vi.fn(),
  open: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/lib/session-token", () => ({ authFetch: mocks.fetch }));
vi.mock("@/hooks/use-soft-query", () => ({ useSoftQuery: mocks.accounts }));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: () => true }));
vi.mock("convex/react", async (original) => ({
  ...await original<typeof import("convex/react")>(),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "evalRunStarts:requestBenchmarkApproval" ? mocks.request : mocks.decide,
}));
vi.mock("@/components/evals/use-eval-handlers", () => ({
  useJourneyRunLaunch: () => mocks,
}));
vi.mock("@/components/project-environments/use-environment-label-context", () => ({
  useEnvironmentLabelContext: () => ({
    hostName: (id: string) => id === "host-1" ? "Checkout client" : undefined,
    modelName: (id: string) => id === "model-1" ? "Standard" : "Fast",
  }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: (projectId: string, options?: { includeAdhoc?: boolean }) => [
    { environmentId: "env-a", name: "Standalone sandbox", revision: 2 },
    { environmentId: "env-b", name: "Other environment", revision: 1 },
    ...(projectId === "project-1" && options?.includeAdhoc ? [
      { environmentId: "fast", origin: "adhoc", hostId: "host-1", modelId: "model-2", revision: 1 },
      { environmentId: "composed", origin: "adhoc", hostId: "host-1", modelId: "model-1", revision: 3 },
      { environmentId: "unrelated", name: "Other composition", revision: 4 },
    ] : []),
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
const attemptScope = 'journey-run:["project-1","suite-1","case-1","r1"]';
const props = {
  projectId: "project-1",
  suite,
  caseId: "case-1",
  persona: { personaRefId: "persona-1", name: "Leo" },
  revisionId: "r1",
  revision: 1,
  pinned: true,
  steps: [{ id: "prompt", kind: "prompt", prompt: "Find a hotel" }] satisfies TestStep[],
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
  vi.clearAllMocks();
  saveJourneyRunAttempt(attemptScope, null);
  mocks.start.mockReset();
  mocks.recover.mockReset();
  mocks.accounts.mockReset().mockReturnValue({ data: { canEdit: false, servers: [] } });
  mocks.quote.mockImplementation((current) =>
    current ? quote : { status: "idle", error: null, estimate: null },
  );
});

it("drops a revoked identity without substituting an account in open preflight", async () => {
  mocks.accounts.mockReturnValue({ data: { canEdit: true, servers: [{
    serverId: "server", serverName: "Hotels", status: "ready", choices: [],
    selected: { connectionId: "private-id", label: "Test guest" },
  }] } });
  const { rerender } = render(<JourneyRunReview {...props} />);
  expect(mocks.accounts).not.toHaveBeenCalledWith("testSuiteAccountSelections:getPersonaAccounts", expect.anything());
  await chooseTarget();
  expect(mocks.accounts).toHaveBeenCalledWith("testSuiteAccountSelections:getPersonaAccounts", {
    projectId: "project-1", suiteId: "suite-1", environmentId: "env-a", personaId: "persona-1",
  });
  expect(screen.getByText("Saved test accounts for Leo")).toBeVisible();
  expect(screen.getByText("Run as Test guest")).toBeVisible();
  expect(screen.queryByText(/private-id/)).toBeNull();
  mocks.accounts.mockReturnValue({ data: { canEdit: true, servers: [{
    serverId: "server", serverName: "Hotels", status: "unavailable",
    choices: [{ connectionId: "other-id", label: "Other guest" }],
  }] } });
  rerender(<JourneyRunReview {...props} />);
  expect(screen.getByText(/Choose another test account/)).toBeVisible();
  expect(screen.queryByText(/Test guest|Other guest/)).toBeNull();
  expect(screen.getByRole("combobox", { name: "Hotels: Run as" }))
    .toHaveTextContent("Reconnect a test account");
  expect(mocks.start).not.toHaveBeenCalled();
});

const toolSteps: TestStep[] = [{
  id: "tool",
  kind: "toolCall",
  serverId: "hotels",
  serverName: "Hotels",
  toolName: "search",
  arguments: { location: "Paris" },
}];
const widgetDefaultHint = "Without Journey or Benchmark checks, this Journey must display a widget to pass.";

const scripted = [{ ...toolSteps[0], kind: "toolCall", toolName: "complete_first", arguments: {}, serverName: "Tasks" }] satisfies TestStep[];
const pin = { testCaseId: "case-1", evalScenarioRevisionId: "r1" };
const hashes = { planHash: "a".repeat(64), inputHash: "b".repeat(64) };
const account = "Test account 1";
const request = { projectId: "project-1", suiteId: "suite-1", caseIds: ["case-1"], environmentIds: ["env-a"], repetitions: 1 };
const ref = { projectId: request.projectId, requestId: "request" };
const cell = { ...pin, environmentId: "env-a", cellIndex: 0, repetition: 1, maximumMicros: 0, testAccount: account };
const plan = {
  ...request, ...hashes, requiresNarrowing: false, pins: [pin], cells: [cell],
  environments: [{ environmentId: "env-a", revision: 2 }],
  cases: [{ pin, journeyRevision: 1, judgeEnabled: false }],
};
const details = {
  ...ref, ...hashes, suiteId: request.suiteId, status: "pending",
  requiredMicros: 0, limitMicros: 0, allowedVariants: ["benchmark"], requiresNarrowing: false,
  expiresAt: Date.now() + 600000, cells: [{ ...cell, journeyRevision: 1, environmentRevision: 2 }],
};
const input = { suiteId: request.suiteId, caseId: "case-1", revisionId: "r1", environmentId: "env-a", testAccount: true };
const capability = { ...hashes, available: true, maximumMicros: 0, testAccount: account, selection: { projectId: ref.projectId, ...input } };

const check = {
  id: "check", kind: "assert",
  assertion: { type: "toolCalledWith", toolName: "complete_first", args: { args: {} } },
} satisfies TestStep;

async function reviewAccount(benchmarkRun = false, overrides = {}, approval = {}, steps: TestStep[] = scripted) {
  const live = { plan: { ...plan, ...overrides }, approval: { ...details, ...approval } };
  mocks.accounts.mockImplementation((name, args) => ({
    data: args === "skip" ? undefined : name === "testSuites:planBenchmark" ? live.plan :
      name === "evalRunStarts:reviewBenchmarkApproval" ? live.approval : { servers: [] },
  }));
  mocks.quote.mockReturnValue({ status: "ready", estimate: { coverage: "none" } });
  mocks.request.mockResolvedValue(ref);
  mocks.decide.mockImplementation(async () => {
    Object.assign(live.approval, { status: "active", allowanceId: "grant" });
  });
  mocks.fetch.mockImplementation(async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith("/estimate"))
      return Response.json({ coverage: "none", journeyCapability: capability });
    return Response.json(benchmarkRun ?
      { ...hashes, requestKey: body.requestKey, excluded: [], runs: [{ runId: "run", cellIndex: 0 }] } :
      { suiteId: request.suiteId, runId: "run" });
  });
  const element = () => <JourneyRunReview {...props} steps={steps} benchmarkRun={benchmarkRun} />;
  const page = render(element());
  await chooseTarget();
  return { live, refresh: () => page.rerender(element()) };
}

it.each(["JOURNEY_ISOLATION_BUSY", undefined])("keeps ordinary mock retry after quote failure %s", async (journeyRefusal) => {
  const { refresh } = await reviewAccount(false, { cells: [{ ...cell, testAccount: undefined, mock: { version: 1 } }] });
  mocks.quote.mockReturnValue({ status: "error", journeyRefusal, error: "Estimate failed" });
  refresh();
  expect(screen.queryByText("Review approval")).toBeNull();
  expect(screen.getByText("Run")).toBeDisabled();
  mocks.quote.mockReturnValue(quote);
  await userEvent.click(screen.getByText("Refresh estimate"));
  expect(screen.getByText("Run")).toBeEnabled();
});

it.each([false, true])("accepts a matching passive assertion (Benchmark: %s)", async (benchmark) => {
  await reviewAccount(benchmark, {}, {}, [...scripted, check]);
  await userEvent.click(screen.getByText("Review approval"));
  expect(await screen.findByText("Approve $0")).toBeVisible();
});

it.each([scripted[0], { ...check, assertion: { ...check.assertion, toolName: "other" } }])("refuses extra calls or mismatched assertions %j", async (extra) => {
  await reviewAccount(false, {}, {}, [...scripted, extra]);
  expect(screen.queryByText("Review approval")).toBeNull();
});

it.each([false, true])("requires a reviewed zero-dollar approval before launch (Benchmark: %s)", async (benchmark) => {
  const user = userEvent.setup();
  await reviewAccount(benchmark);
  expect(screen.getByText(account)).toBeVisible();
  expect(screen.queryByText(widgetDefaultHint)).toBeNull();
  expect(mocks.request).not.toHaveBeenCalled();
  await user.click(screen.getByText("Review approval"));
  expect(mocks.request).toHaveBeenCalledExactlyOnceWith({ request, ...hashes });
  expect(mocks.decide).not.toHaveBeenCalled();
  await user.click(await screen.findByText("Approve $0"));
  expect(mocks.decide).toHaveBeenCalledExactlyOnceWith({ ...ref, approve: true });
  expect(mocks.fetch).toHaveBeenCalledTimes(benchmark ? 0 : 1);
  await user.click(await screen.findByText(benchmark ? "Run Benchmark" : "Run Journey"));
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith(request.suiteId, "run");
  expect(mocks.start).not.toHaveBeenCalled();
  const [url, init] = mocks.fetch.mock.calls.at(-1)!;
  expect(String(url)).toContain(benchmark ? "/eval-benchmarks/run" : "/eval-journeys/run");
  const grant = { allowanceId: "grant", confirmSpend: true };
  expect(JSON.parse(init.body)).toEqual(benchmark ? {
    suiteId: request.suiteId, caseIds: request.caseIds, environmentIds: request.environmentIds, repetitions: 1,
    ...hashes, ...grant, pins: [pin], requestKey: expect.any(String),
  } : { ...input, ...grant, reviewedCapability: capability, idempotencyKey: expect.any(String) });
});

it.each([
  { blocked: "UNSUPPORTED" }, { requiresNarrowing: true }, { cells: [cell, cell] },
  { cells: [{ ...cell, maximumMicros: 1 }] }, { cells: [{ ...cell, testAccount: "" }] },
  { cells: [{ ...cell, reason: "revoked" }] }, { cells: [{ ...cell, environmentId: "other" }] },
  { pins: [{ ...pin, evalScenarioRevisionId: "r2" }] },
  { cases: [{ ...plan.cases[0], simulation: {} }] }, { cases: [{ ...plan.cases[0], judgeEnabled: true }] },
])("never offers approval for an unsupported plan %j", async (overrides) => {
  await reviewAccount(false, overrides);
  expect(screen.getByText("Run")).toBeDisabled();
  expect(screen.getByText("Refresh estimate")).toBeVisible();
  expect(screen.queryByText(account)).toBeNull();
  expect(screen.queryByText("Review approval")).toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

const activeApproval = "This run uses an existing $0 approval for this account and plan.";

it.each([false, true])("identifies a reused approval before explicit Run (Benchmark: %s)", async (benchmark) => {
  await reviewAccount(benchmark, {}, { status: "active", allowanceId: "grant" });
  expect(screen.queryByText(activeApproval)).toBeNull();
  await userEvent.click(screen.getByText("Review approval"));
  expect(await screen.findByText(activeApproval)).toBeVisible();
  expect(screen.queryByText("Approve $0")).toBeNull();
  expect(mocks.decide).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenCalledTimes(benchmark ? 0 : 1);
  await userEvent.click(screen.getByText(benchmark ? "Run Benchmark" : "Run Journey"));
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith(request.suiteId, "run");
  expect(mocks.decide).not.toHaveBeenCalled();
});

it("invalidates the approved action on a new input hash with the same label", async () => {
  const { live, refresh } = await reviewAccount(true, {}, { status: "active", allowanceId: "grant" });
  await userEvent.click(screen.getByText("Review approval"));
  expect(await screen.findByText("Run Benchmark")).toBeVisible();
  live.plan.inputHash = "c".repeat(64);
  refresh();
  expect(screen.queryByText(activeApproval)).toBeNull();
  expect(screen.queryByText("Run Benchmark")).toBeNull();
  expect(screen.getByText("Review approval")).toBeVisible();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("cannot retry a reviewed attempt as an ordinary mock after the account disappears", async () => {
  const { live } = await reviewAccount(true, {}, { status: "active", allowanceId: "grant" });
  await userEvent.click(screen.getByText("Review approval"));
  mocks.fetch.mockRejectedValueOnce(new Error("lost response"));
  await userEvent.click(await screen.findByText("Run Benchmark"));
  live.plan.cells = [];
  mocks.quote.mockReturnValue(quote);
  mocks.recover.mockResolvedValue(false);
  await userEvent.click(await screen.findByText("Check for run"));
  expect(screen.queryByText("Review approval")).toBeNull();
  expect(screen.getByText("Run")).toBeDisabled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("rechecks the same approval and key on a lookup miss", async () => {
  await reviewAccount(true, {}, { status: "active", allowanceId: "grant" });
  await userEvent.click(screen.getByText("Review approval"));
  mocks.fetch.mockRejectedValueOnce(new Error("lost response"));
  await userEvent.click(await screen.findByText("Run Benchmark"));
  mocks.recover.mockResolvedValue(false);
  await userEvent.click(await screen.findByText("Check for run"));
  await userEvent.click(await screen.findByText("Review approval"));
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  await userEvent.click(await screen.findByText("Run Benchmark"));
  expect(mocks.fetch.mock.calls[1][1].body).toEqual(mocks.fetch.mock.calls[0][1].body);
});

it.each([{ status: "revoked" }, { stale: true }, { expiresAt: 1 }, { limitMicros: 2 }])("refuses an invalid approval %j", async (approval) => {
  await reviewAccount(true, {}, approval);
  await userEvent.click(screen.getByText("Review approval"));
  expect(await screen.findByRole("alert")).toHaveTextContent("no longer matches");
  expect(mocks.decide).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("recovers an uncertain launch by its cell key without another write", async () => {
  await reviewAccount(true, {}, { status: "active", allowanceId: "grant" });
  await userEvent.click(screen.getByText("Review approval"));
  mocks.fetch.mockRejectedValueOnce(new Error("lost response"));
  await userEvent.click(await screen.findByText("Run Benchmark"));
  const key = JSON.parse(mocks.fetch.mock.calls[0][1].body).requestKey;
  mocks.recover.mockResolvedValue(true);
  await userEvent.click(await screen.findByText("Check for run"));
  expect(mocks.recover).toHaveBeenCalledExactlyOnceWith("suite-1", `benchmark:${key}:0`);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("explains the widget default only while reviewing a pinned tool-only Journey", async () => {
  const view = render(<JourneyRunReview {...props} steps={toolSteps} />);
  await chooseTarget();
  expect(screen.getByText(widgetDefaultHint)).toBeVisible();
  expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
  view.rerender(<JourneyRunReview {...props} steps={toolSteps} pinned={false} />);
  expect(screen.queryByText(widgetDefaultHint)).toBeNull();
});

it.each([
  ["prompted", props.steps],
  ["mixed tool and prompt", [...toolSteps, ...props.steps]],
  ["no tool call", [{ id: "assert", kind: "assert", assertion: { type: "widgetRendered" } }] satisfies TestStep[]],
])("does not show the widget default for a %s Journey", async (_label, steps) => {
  render(<JourneyRunReview {...props} steps={steps} />);
  await chooseTarget();
  expect(screen.queryByText(widgetDefaultHint)).toBeNull();
});

const noToolErrors: Predicate = { type: "noToolErrors" };
it.each<{
  name: string;
  defaults?: Predicate[];
  caseChecks?: ComponentProps<typeof JourneyRunReview>["caseChecks"];
}>([
  { name: "case", caseChecks: { predicates: { mode: "replace", list: [noToolErrors] } } },
  { name: "Benchmark", defaults: [noToolErrors] },
  { name: "legacy case", caseChecks: { successPredicates: [noToolErrors] } },
])("does not claim the widget default with effective $name noToolErrors checks", async ({ defaults, caseChecks }) => {
  render(<JourneyRunReview {...props} steps={toolSteps}
    suite={{ ...suite, defaultPredicates: defaults }} caseChecks={caseChecks} />);
  await chooseTarget();
  expect(screen.queryByText(widgetDefaultHint)).toBeNull();
  expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
});

it("explains the widget default when the case explicitly clears Benchmark checks", async () => {
  render(<JourneyRunReview {...props} steps={toolSteps}
    suite={{ ...suite, defaultPredicates: [noToolErrors] }}
    caseChecks={{ predicates: { mode: "replace", list: [] } }} />);
  await chooseTarget();
  expect(screen.getByText(widgetDefaultHint)).toBeVisible();
});

it("distinguishes unnamed Benchmark targets and quotes and launches the selected one", async () => {
  render(<JourneyRunReview {...props} suite={{ ...suite, environmentIds: ["fast", "composed"] }} />);
  await userEvent.click(screen.getByRole("combobox"));
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(screen.getByRole("option", { name: "Checkout client · Fast" })).toBeVisible();
  await userEvent.click(screen.getByRole("option", { name: "Checkout client · Standard" }));
  expect(screen.getByText("Checkout client · Standard · revision 3")).toBeVisible();
  const composed = { ...selection, environmentId: "composed" };
  expect(mocks.quote.mock.lastCall).toEqual([composed, 3, 0]);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    composed, expect.any(String), quote.estimate.journeyCapability,
  );
});

it("shows the quote before Run and submits the same selection once", async () => {
  render(<JourneyRunReview {...props} />);
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  await chooseTarget();
  expect(screen.getByText("Revision 1")).toBeVisible();
  expect(screen.getByText("Standalone sandbox · revision 2")).toBeVisible();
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
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    selection, expect.any(String), quote.estimate.journeyCapability,
  );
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

it("requires review when the target and grading change at the same environment revision", async () => {
  const updatedCapability = {
    ...quote.estimate.journeyCapability,
    mockVersion: 2,
    goalCompletion: { role: "advisory", threshold: 0.95 },
  };
  const updatedQuote = {
    ...quote,
    estimate: { ...quote.estimate, journeyCapability: updatedCapability },
  };
  const refused = Object.assign(new Error("Reviewed capability changed"), {
    code: "JOURNEY_STALE_PIN",
    reason: "JOURNEY_CAPABILITY_CHANGED",
  });
  let publishQuote: (() => void) | undefined;
  mocks.start.mockRejectedValueOnce(refused);
  const review = render(<JourneyRunReview {...props} />);
  mocks.quote.mockImplementation((current, _revision, refresh) => {
    if (!current) return { status: "idle", error: null, estimate: null };
    if (!refresh) return quote;
    publishQuote = () => {
      mocks.quote.mockReturnValue(updatedQuote);
      review.rerender(<JourneyRunReview {...props} />);
    };
    return { status: "loading", error: null, estimate: null };
  });
  await chooseTarget();
  expect(screen.getByText("Mock version 1")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));

  expect(screen.getByRole("alert").textContent).toBe(
    "The environment or grading changed. Review the updated estimate before selecting Run.",
  );
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  expect(screen.queryByText("Mock version 1")).toBeNull();
  expect(mocks.quote.mock.lastCall).toEqual([selection, 2, 1]);
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    selection, expect.any(String), quote.estimate.journeyCapability,
  );

  act(() => publishQuote?.());
  expect(screen.getByText("Mock version 2")).toBeVisible();
  expect(screen.getByText(/Advisory · 95% threshold/)).toBeVisible();
  expect(mocks.start).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(mocks.start).toHaveBeenLastCalledWith(selection, expect.any(String), updatedCapability);
  expect(mocks.start.mock.calls[1][1]).not.toBe(mocks.start.mock.calls[0][1]);
});

it("recovers an admitted run by the original key after dismissal even if estimating would be busy", async () => {
  const review = render(<JourneyRunReview {...props} />);
  await chooseTarget();
  mocks.start.mockImplementationOnce(async () => {
    mocks.quote.mockImplementation((current) => current
      ? { status: "error", error: "JOURNEY_ISOLATION_BUSY", estimate: null }
      : { status: "idle", error: null, estimate: null });
    throw new TypeError("Lost the launch response");
  });
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  const originalKey = mocks.start.mock.calls[0][1];
  expect(screen.getByRole("alert")).toHaveTextContent("Check for run");
  expect(mocks.quote.mock.lastCall?.[0]).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(attemptScope) ?? "null"))
    .toEqual({ environmentId: "env-a", key: originalKey });

  review.unmount();
  render(<JourneyRunReview {...props} />);
  expect(mocks.recover).not.toHaveBeenCalled();
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.quote.mock.lastCall?.[0]).toBeNull();
  expect(screen.queryByRole("button", { name: "Run" })).toBeNull();

  mocks.recover.mockRejectedValueOnce(new Error("Permission lost"));
  await userEvent.click(screen.getByRole("button", { name: "Check for run" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Verify your Benchmark access");
  mocks.recover.mockResolvedValueOnce(true);
  await userEvent.click(screen.getByRole("button", { name: "Check for run" }));
  expect(mocks.recover.mock.calls).toEqual([["suite-1", originalKey], ["suite-1", originalKey]]);
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(attemptScope)).toBeNull();
});

it("requires a fresh estimate and explicit Run with the same key after a lookup miss", async () => {
  mocks.start.mockRejectedValueOnce(new TypeError("Lost the launch response"));
  mocks.recover.mockResolvedValueOnce(false);
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  const originalKey = mocks.start.mock.calls[0][1];
  mocks.quote.mockImplementation((current, _revision, refresh) =>
    current && refresh
      ? { status: "error", error: "Isolation is busy. Select Refresh estimate.", estimate: null }
      : { status: "idle", error: null, estimate: null },
  );
  await userEvent.click(screen.getByRole("button", { name: "Check for run" }));
  expect(mocks.recover).toHaveBeenCalledExactlyOnceWith("suite-1", originalKey);
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Check for run" })).toBeEnabled();

  mocks.quote.mockReturnValue(quote);
  await userEvent.click(screen.getByRole("button", { name: "Refresh estimate" }));
  expect(mocks.start).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(mocks.start).toHaveBeenLastCalledWith(selection, originalKey, quote.estimate.journeyCapability);
});

it.each([
  ["JOURNEY_ACCESS_DENIED", "access"],
  ["JOURNEY_STALE_PIN", "Benchmark changed"],
  ["JOURNEY_REQUIRED_JUDGE_UNAVAILABLE", "Required goal grading"],
  ["JOURNEY_ISOLATION_BUSY", /^This environment is busy\. Wait for the other run to finish or choose another environment\.$/],
  ["JOURNEY_ISOLATION_UNAVAILABLE", /built-in runner.*standalone mock without authentication or the Journey reference server/],
  ["JOURNEY_UNSUPPORTED_LAUNCH", "doesn’t support"],
  ["IDEMPOTENCY_CONFLICT", "run history"],
] as const)("explains %s and unlocks the selector after a refused launch", async (code, hint) => {
  mocks.start.mockRejectedValueOnce(Object.assign(new Error("Private detail"), { code }));
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(screen.getByRole("alert")).toHaveTextContent(hint);
  expect(screen.queryByText(/Private detail/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check for run" })).toBeNull();
  expect(screen.getByRole("combobox")).toBeEnabled();
  expect(sessionStorage.getItem(attemptScope)).toBeNull();
  expect(mocks.quote.mock.lastCall).toEqual([code === "JOURNEY_ISOLATION_UNAVAILABLE" ? null : selection, 2, 1]);
  expect(mocks.start).toHaveBeenCalledTimes(1);
});

const quota = new ConvexError({
  code: "billing_limit_reached", limit: "maxEvalIterationsPerMonth",
  allowedValue: 25, message: "Private detail",
});

it("does not infer a billing refusal from unstructured text", async () => {
  mocks.start.mockRejectedValueOnce(new Error(JSON.stringify(quota.data)));
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Check for run");
  expect(screen.queryByText(/Private detail/)).toBeNull();
  expect(sessionStorage.getItem(attemptScope)).not.toBeNull();
});

it.each([
  [quota, "eval iteration limit (25). Upgrade to continue."],
  [new ConvexError({
    code: "billing_feature_not_included", feature: "evals", plan: "free",
    upgradePlan: "team", message: "Private detail",
  }), "Upgrade to Team to continue."],
  [new ConvexError({ code: "billing_limit_reached", message: "Private detail" }), "Check Billing"],
] as const)("explains a structured billing refusal without starting recovery: %s", async (error, hint) => {
  mocks.start.mockRejectedValueOnce(error);
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(screen.getByRole("alert")).toHaveTextContent(hint);
  expect(screen.queryByText(/Private detail/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check for run" })).toBeNull();
  expect(screen.getByRole("combobox")).toBeEnabled();
  expect(sessionStorage.getItem(attemptScope)).toBeNull();
});

it.each([
  [Object.assign(new Error(), { code: "JOURNEY_ISOLATION_BUSY" }), "busy"],
  [quota, "eval iteration limit"],
] as const)("keeps the original key when a retry is refused after a miss: %s", async (error, hint) => {
  saveJourneyRunAttempt(attemptScope, { environmentId: "env-a", key: "original" });
  mocks.recover.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  mocks.start.mockRejectedValueOnce(error);
  render(<JourneyRunReview {...props} />);
  const check = screen.getByRole("button", { name: "Check for run" });
  await userEvent.click(check);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(screen.getByRole("alert")).toHaveTextContent(hint);
  expect(screen.getByRole("button", { name: "Discard attempt" })).toBeEnabled();
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(selection, "original", quote.estimate.journeyCapability);
  await userEvent.click(check);
  expect(mocks.recover.mock.calls).toEqual([["suite-1", "original"], ["suite-1", "original"]]);
  expect(sessionStorage.getItem(attemptScope)).toBeNull();
});

it("keeps an unknown launch recoverable until a lookup miss and explicit reset", async () => {
  mocks.start.mockRejectedValueOnce(Object.assign(new Error("Unknown"), { code: "INTERNAL_ERROR" }));
  const review = render(<JourneyRunReview {...props} />);
  await chooseTarget();
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  const key = mocks.start.mock.calls[0][1];
  review.unmount();
  render(<JourneyRunReview {...props} suite={{ ...suite, environmentIds: ["env-b"] }} />);
  const reset = () => screen.queryByRole("button", { name: "Discard attempt" });
  expect(reset()).toBeNull();
  expect(screen.getByRole("combobox")).toBeDisabled();
  mocks.recover.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(false);
  const check = screen.getByRole("button", { name: "Check for run" });
  await userEvent.click(check);
  expect(reset()).toBeNull();
  await userEvent.click(check);
  expect(mocks.recover).toHaveBeenLastCalledWith("suite-1", key);
  expect(screen.getByText(/original environment isn’t available/)).toBeVisible();
  expect(screen.getByText(/duplicate/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Discard attempt" }));
  expect(sessionStorage.getItem(attemptScope)).toBeNull();
  expect(mocks.quote.mock.lastCall?.[0]).toBeNull();
  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(screen.getByRole("option", { name: "Other environment" }));
  const other = journeyRunSelection("suite-1", "env-b", "case-1", "r1");
  expect(mocks.quote.mock.lastCall?.[0]).toEqual(other);
  expect(screen.getByText(/12 credits/)).toBeVisible();
  expect(mocks.start).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Run" }));
  expect(mocks.start).toHaveBeenLastCalledWith(other, expect.any(String), quote.estimate.journeyCapability);
  expect(mocks.start.mock.calls[1][1]).not.toBe(key);
});

it.each([
  ["JOURNEY_ISOLATION_UNAVAILABLE", /standalone mock without authentication or the Journey reference server/, false],
  ["JOURNEY_ISOLATION_BUSY", /Wait for the other run/, true],
] as const)("explains %s before launch and offers refresh only for a busy target", async (code, hint, canRetry) => {
  mocks.quote.mockImplementation((current) => current
    ? { status: "error", estimate: null, error: "Private detail", journeyRefusal: code }
    : { status: "idle", estimate: null, error: null });
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  expect(screen.getByRole("alert")).toHaveTextContent(hint);
  expect(screen.queryByText(/Private detail|disposable preview/)).toBeNull();
  expect(screen.getByRole("combobox")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  const refresh = screen.queryByRole("button", { name: "Refresh estimate" });
  if (canRetry) expect(refresh).toBeEnabled();
  else expect(refresh).toBeNull();
  expect(mocks.start).not.toHaveBeenCalled();
});

it.each(["estimate", "launch"])("links the %s refusal to Environment and clears it on a supported selection", async (phase) => {
  const code = "JOURNEY_ISOLATION_UNAVAILABLE";
  if (phase === "estimate") {
    mocks.quote.mockImplementation((current) => current?.environmentId === "env-a"
      ? { status: "error", estimate: null, error: "Private detail", journeyRefusal: code }
      : current ? quote : { status: "idle", estimate: null, error: null });
  } else {
    mocks.start.mockRejectedValueOnce(Object.assign(new Error("Private detail"), { code }));
  }
  render(<JourneyRunReview {...props} suite={{ ...suite, environmentIds: ["env-a", "env-b"] }} />);
  const environment = screen.getByRole("combobox", { name: "Environment" });
  const run = () => screen.getByRole("button", { name: "Run" });
  await userEvent.click(environment);
  await userEvent.click(screen.getByRole("option", { name: "Standalone sandbox" }));
  if (phase === "launch") await userEvent.click(run());
  const alert = screen.getByRole("alert");
  expect(alert).toHaveAttribute("data-slot", "field-error");
  expect(environment).toHaveAttribute("aria-invalid", "true");
  expect(environment).toHaveAttribute("aria-describedby", alert.id);
  expect(environment).toHaveAccessibleDescription(/MCPJam can’t isolate this Journey here/);
  expect(screen.queryByText(/Private detail|12 credits|Estimated usage/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh estimate" })).toBeNull();
  expect(run()).toBeDisabled();

  await userEvent.click(environment);
  await userEvent.click(screen.getByRole("option", { name: "Other environment" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(environment).not.toHaveAttribute("aria-invalid");
  expect(environment).not.toHaveAttribute("aria-describedby");
  expect(screen.getByText(/12 credits/)).toBeVisible();
  expect(run()).toBeEnabled();
});

it("disables Run when required goal grading is unavailable", async () => {
  mocks.quote.mockImplementation((current) => ({
    status: current ? "error" : "idle",
    estimate: null,
    error: current ? "Required goal grading is unavailable." : null,
  }));
  render(<JourneyRunReview {...props} />);
  await chooseTarget();
  expect(screen.getByRole("alert")).toHaveTextContent("Required goal grading is unavailable.");
  expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Refresh estimate" })).toBeEnabled();
  expect(mocks.start).not.toHaveBeenCalled();
});
