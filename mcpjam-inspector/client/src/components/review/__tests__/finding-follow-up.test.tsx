import { afterEach, beforeEach, describe, it, vi, expect } from "vitest";
import { getFunctionName } from "convex/server";
import { fireEvent, renderWithProviders, screen, waitFor } from "@/test";
import { FindingFollowUpActions } from "../finding-follow-up-actions";
import type { Resolution } from "../finding-follow-up-api";

const mock = vi.hoisted(() => ({
  enabled: true,
  library: true,
  denied: false,
  propose: vi.fn(),
  save: vi.fn(),
  verify: vi.fn(),
  trace: vi.fn(),
  settings: vi.fn(),
  resolution: null as Resolution | null,
}));

vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreview: () => mock.enabled,
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (flag: string) =>
    flag === "evaluator-library"
      ? mock.library
      : flag === "eval-code-evaluators",
}));
vi.mock("@/lib/app-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-navigation")>()),
  useAppNavigate: () => vi.fn(),
}));
vi.mock("@/components/chat-v2/chat-input/model/provider-logo", () => ({
  ProviderLogo: () => null,
}));
vi.mock("../../evals/trace-viewer", () => ({
  TraceViewer: ({ trace }: { trace: { text: string } }) => <p>{trace.text}</p>,
}));
vi.mock("../../evals/use-selected-run", () => ({
  useSelectedRun: () => ({ run: { runNumber: 1 } }),
}));
vi.mock("@/hooks/use-suite-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-suite-capabilities")>()),
  useSuiteCapabilities: () => ({
    state: "ready",
    capabilities: {
      suiteId: "suite",
      permissions: { "suite.configure": true },
      features: {},
      scorers: {
        checkPolicy: true,
        predicateKinds: [
          "noRepeatedIdenticalCall",
          "finalAssistantMessageNonEmpty",
        ],
      },
      judges: {
        rubricChecks: {
          questionKinds: ["choice", "score", "yesno"],
          execution: "wired",
        },
        custom: {
          variables: ["final_answer"],
          maxJudges: 5,
          maxPromptLength: 10000,
          execution: "wired",
        },
      },
    },
  }),
}));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string) =>
    mock.denied
      ? { error: new Error("Unavailable") }
      : {
          data:
            name === "testSuites:getTestSuite"
              ? {
                  _id: "suite",
                  projectId: "project",
                  name: "Search",
                  revisionNumber: mock.resolution?.revisionNumber,
                  judgeConfig: {
                    rubricChecks: {
                      questions: [
                        {
                          id: "existing",
                          label: "Existing",
                          kind: "yesno",
                          instructions: "Good?",
                          pass: { answer: "yes" },
                        },
                      ],
                    },
                  },
                  gradingEngine: { mode: "enforce" },
                  verdictPolicyVersion: 2,
                }
              : mock.resolution,
        },
}));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useConvex: () => ({ query: mock.propose }),
  useAction: () => mock.trace,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    ({
      "testSuites:addFindingCheck": mock.save,
      "reviewFindings:verifyFix": mock.verify,
      "testSuites:applySuiteSettings": mock.settings,
    })[getFunctionName(ref)],
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) !== "reviewFindings:listForRun"
      ? []
      : {
          findings: [
            { _id: "finding", status: "accepted", title: "Repeated lookup" },
          ],
        },
  usePaginatedQuery: () => ({
    status: "Exhausted",
    results: [
      { _id: "old", suiteId: "suite", runNumber: 1, status: "completed" },
      {
        _id: "experiment",
        suiteId: "suite",
        runNumber: 2,
        status: "completed",
        experimentOrigin: {},
      },
      {
        _id: "later",
        suiteId: "suite",
        runNumber: 3,
        status: "completed",
        result: "failed",
        createdAt: 1000,
      },
    ],
  }),
}));

const scope = {
  findingId: "finding",
  suiteId: "suite",
  projectId: "project",
  sourceRunId: "source",
};
const actions = (
  <FindingFollowUpActions
    projectId="project"
    findingId="finding"
    suiteId="suite"
    runId="source"
  />
);
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
function inspect() {
  click("Verify fix");
  expect(screen.queryByText("Inspect run #2")).toBeNull();
  click("Inspect run #3");
}
function draft() {
  click("Create evaluator");
  click("Assertions");
  fireEvent.change(screen.getByRole("textbox", { name: "Search assertions" }), {
    target: { value: "identical" },
  });
  click(/No identical call repeated back-to-back/);
  click("Add assertions");
}

beforeEach(() => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  mock.enabled = true;
  mock.library = true;
  mock.denied = false;
  mock.trace.mockImplementation(async ({ iterationId }) => ({
    messages: [{ role: "assistant", content: "One lookup." }],
    text: "Trace " + iterationId,
  }));
  mock.resolution = {
    state: "open",
    acceptedAt: 123,
    draftTools: ["lookup", "search"],
    history: [],
    revisionNumber: 4,
    link: null,
    evidence: null,
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Accepted finding follow-up", () => {
  const backtested = {
    type: "noRepeatedIdenticalCall",
    role: "advisory",
    toolName: "search",
  };
  async function reviewDraft() {
    mock.propose.mockResolvedValue({
      assertions: { mode: "extend", list: [backtested] },
    });
    click("Create evaluator");
    expect(mock.propose).not.toHaveBeenCalled();
    expect(
      screen
        .getByText("Review draft for lookup")
        .compareDocumentPosition(screen.getByText("Start from scratch")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    click("Review draft for search");
    await screen.findByRole("button", { name: "Save to Benchmark" });
    expect(
      screen.getByText(/No identical call repeated back-to-back.*search/),
    ).toBeVisible();
    expect(mock.save).not.toHaveBeenCalled();
  }
  it("reviews the chosen server draft without a write and saves only after confirmation", async () => {
    renderWithProviders(actions);
    await reviewDraft();
    const [ref, args] = mock.propose.mock.calls[0];
    expect(getFunctionName(ref)).toBe("reviewFindings:proposeFindingEvaluator");
    expect(args).toEqual({ ...scope, acceptedAt: 123, toolName: "search" });
    click("Keep editing");
    expect(mock.save).not.toHaveBeenCalled();
    click("Review draft for search");
    await screen.findByRole("button", { name: "Save to Benchmark" });
    click("Save to Benchmark");
    await screen.findByText("Evaluator saved");
    expect(mock.save).toHaveBeenCalledExactlyOnceWith({
      ...scope,
      acceptedAt: 123,
      proposed: true,
      expectedRevisionNumber: 4,
      check: {
        ...backtested,
        evaluator: { id: expect.any(String), version: 1 },
      },
    });
    expect(mock.settings).not.toHaveBeenCalled();
  });
  it.each(["acceptance", "revision", "link", "access"])(
    "blocks confirmation after changed %s",
    async (change) => {
      const view = renderWithProviders(actions);
      await reviewDraft();
      if (!mock.resolution) throw Error();
      if (change === "acceptance") mock.resolution.acceptedAt++;
      if (change === "revision") mock.resolution.revisionNumber++;
      if (change === "link")
        mock.resolution.link = {
          id: "existing",
          version: 1,
          check: { type: "noRepeatedIdenticalCall", role: "advisory" },
        };
      if (change === "access") mock.denied = true;
      view.rerender(
        <FindingFollowUpActions
          projectId="project"
          findingId="finding"
          suiteId="suite"
          runId="source"
        />,
      );
      const save = screen.queryByRole("button", { name: "Save to Benchmark" });
      if (save) expect(save).toBeDisabled();
      expect(mock.save).not.toHaveBeenCalled();
    },
  );
  it("keeps manual methods when the proposal is unavailable", async () => {
    mock.propose.mockRejectedValueOnce(new Error("Unavailable"));
    renderWithProviders(actions);
    click("Create evaluator");
    click("Review draft for lookup");
    await screen.findByText(/Couldn’t load the draft/);
    expect(screen.getByText("Assertions")).toBeVisible();
    expect(mock.save).not.toHaveBeenCalled();
  });
  it.each(["Decision questions", "Judge prompt"])(
    "appends %s without replacing existing checks or claiming a link",
    async (method) => {
      renderWithProviders(actions);
      click("Create evaluator");
      expect(screen.getByRole("button", { name: "Code" })).toBeVisible();
      click(method);
      const question = method === "Decision questions";
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
        target: { value: "Evidence" },
      });
      fireEvent.change(
        screen.getByRole("textbox", {
          name: question ? "Question" : "Judge prompt",
        }),
        {
          target: {
            value: question
              ? "Is evidence present?"
              : "Check {{final_answer}} for evidence.",
          },
        },
      );
      click(question ? "Add question" : "Add judge");
      expect(screen.getByText(/won’t be linked/)).toBeVisible();
      click("Save to Benchmark");
      await screen.findByText("Evaluator saved");
      expect(mock.settings).toHaveBeenCalledExactlyOnceWith({
        suiteId: "suite",
        expectedRevisionNumber: 4,
        revision: { source: "ui" },
        judgeConfig: expect.objectContaining({
          rubricChecks: expect.objectContaining({
            questions: [
              expect.objectContaining({ id: "existing" }),
              ...(question
                ? [expect.objectContaining({ label: "Evidence" })]
                : []),
            ],
          }),
          ...(question
            ? {}
            : {
                customJudges: expect.objectContaining({
                  judges: [expect.objectContaining({ label: "Evidence" })],
                }),
              }),
        }),
      });
      expect(mock.save).not.toHaveBeenCalled();
    },
  );
  it("refuses a Benchmark from another project", () => {
    renderWithProviders(
      <FindingFollowUpActions
        projectId="other"
        findingId="finding"
        suiteId="suite"
        runId="source"
      />,
    );
    click("Create evaluator");
    expect(screen.getByText(/finding is unavailable/)).toBeVisible();
    expect(screen.queryByText("Assertions")).toBeNull();
  });
  it("stages one report-only assertion with no write until explicit save", async () => {
    renderWithProviders(actions);
    draft();
    expect(mock.save).not.toHaveBeenCalled();
    expect(screen.getByText(/future runs across the Benchmark/)).toBeVisible();
    click("Keep editing");
    click("Add assertions");
    click("Save to Benchmark");
    await screen.findByText("Evaluator saved");
    expect(mock.save).toHaveBeenCalledExactlyOnceWith({
      ...scope,
      acceptedAt: 123,
      expectedRevisionNumber: 4,
      check: expect.objectContaining({
        type: "noRepeatedIdenticalCall",
        role: "advisory",
        evaluator: { id: expect.any(String), version: 1 },
      }),
    });
    expect(mock.settings).not.toHaveBeenCalled();
  });
  it("does not silently rebase the evaluator when the Benchmark changes", () => {
    const view = renderWithProviders(actions);
    draft();
    if (mock.resolution) mock.resolution.revisionNumber++;
    view.rerender(
      <FindingFollowUpActions
        projectId="project"
        findingId="finding"
        suiteId="suite"
        runId="source"
      />,
    );
    expect(
      screen.getByRole("button", { name: "Save to Benchmark" }),
    ).toBeDisabled();
  });
  it.each([
    null,
    { messages: [] },
    { messages: [{ role: "assistant", parts: [] }] },
  ])("blocks unavailable or blank trace %j", async (trace) => {
    if (!mock.resolution) throw Error();
    mock.resolution.evidence = {
      eligible: true,
      reason: null,
      method: "trace",
      sessionIds: ["one"],
      iterationIds: ["a"],
    };
    mock.trace.mockResolvedValueOnce(trace);
    renderWithProviders(actions);
    inspect();
    click("Iteration 1");
    await screen.findByText(
      trace === null
        ? /couldn’t load the trace|no readable evidence/i
        : /no readable evidence/i,
    );
    expect(screen.getByRole("button", { name: "Confirm fix" })).toBeDisabled();
  });
  it.each(["trace", "check"] as const)(
    "requires every repetition for %s despite an unrelated regression",
    async (method) => {
      if (!mock.resolution) throw Error();
      mock.resolution.evidence = {
        eligible: true,
        reason: null,
        method,
        sessionIds: ["one", "two"],
        iterationIds: ["a", "b"],
      };
      if (method === "check")
        mock.resolution.link = {
          id: "linked",
          version: 1,
          check: { type: "noRepeatedIdenticalCall", role: "advisory" },
        };
      renderWithProviders(actions);
      inspect();
      click("Iteration 1");
      await screen.findByText("Trace a");
      expect(
        screen.getByRole("button", { name: "Confirm fix" }),
      ).toBeDisabled();
      click("Iteration 2");
      await screen.findByText("Trace b");
      click("Confirm fix");
      await waitFor(() =>
        expect(mock.verify).toHaveBeenCalledExactlyOnceWith({
          ...scope,
          runId: "later",
          sessionIds: ["one", "two"],
          expectedRevisionNumber: 4,
        }),
      );
    },
  );
  it("shows the verified run instead of asking for a later one", () => {
    if (!mock.resolution) throw Error();
    mock.resolution.state = "verified";
    mock.resolution.history = [{ state: "verified", at: 100, runId: "later" }];
    renderWithProviders(actions);
    inspect();
    expect(screen.getByText("Fix verified on this run.")).toBeVisible();
    expect(screen.queryByText(/No matching evidence/)).toBeNull();
  });
  it("shows a recurrence separately from acceptance and refuses missing evidence", () => {
    if (!mock.resolution) throw Error();
    mock.resolution.state = "reopened";
    mock.resolution.history = [
      { state: "verified", at: 100, runId: "earlier" },
      { state: "reopened", at: 200, runId: "later" },
    ];
    renderWithProviders(actions);
    inspect();
    expect(screen.getByText("Reopened")).toBeVisible();
    expect(screen.getByText("Verification history (2)")).toBeVisible();
    expect(screen.getByText(/No matching evidence/)).toBeVisible();
    expect(screen.queryByText("Confirm fix")).toBeNull();
  });
  it("hides the draft on revocation", () => {
    const view = renderWithProviders(actions);
    draft();
    mock.denied = true;
    view.rerender(
      <FindingFollowUpActions
        projectId="project"
        findingId="finding"
        suiteId="suite"
        runId="source"
      />,
    );
    expect(screen.queryByText("Save to Benchmark")).toBeNull();
    expect(screen.getByText(/finding is unavailable/)).toBeVisible();
  });
  it("keeps verification available without authoring, but neither outside Preview", () => {
    mock.library = false;
    const view = renderWithProviders(actions);
    expect(screen.getByText("Verify fix")).toBeVisible();
    expect(screen.queryByText("Create evaluator")).toBeNull();
    mock.enabled = false;
    view.rerender(
      <FindingFollowUpActions
        projectId="project"
        findingId="finding"
        suiteId="suite"
        runId="source"
      />,
    );
    expect(screen.queryByText("Verify fix")).toBeNull();
  });
});
