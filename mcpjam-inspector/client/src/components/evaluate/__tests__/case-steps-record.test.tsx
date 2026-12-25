import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import {
  act,
  renderHook,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/test";
import { CI_OWNED_REASON_COPY } from "@/lib/evals/is-ci-owned-suite";
import type { EvalCase, EvalSuite } from "@/components/evals/types";
import type { EvalLiveChatPanelProps } from "@/components/evals/eval-live-chat-panel";
import { renderUserContextText } from "@/shared/user-context-message";
import { CaseStepsPage } from "../case-steps/case-steps-page";
import {
  setSessionCaseDraft,
  useSessionCaseDraft,
} from "../case-steps/session-draft-store";

const state = vi.hoisted(() => ({
  update: vi.fn(),
  create: vi.fn(),
  written: vi.fn(),
  getState: vi.fn(),
  propose: vi.fn(),
  panel: null as EvalLiveChatPanelProps | null,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useQueries: (requests: Record<string, unknown>) =>
    requests.result ? { result: suite } : {},
  useQuery: (name: string, args?: unknown) => {
    if (args === "skip") return undefined;
    if (name === "testSuites:getTestSuite") return suite;
    if (name === "testSuites:listTestCases") return [storedCase];
    if (name === "testSuites:getTestSuitesOverview") return [{ suite }];
    return undefined;
  },
  useMutation: (name: string) =>
    name === "testSuites:updateTestCase"
      ? state.update
      : name === "testSuites:createTestCase"
        ? state.create
        : vi.fn(),
}));
vi.mock("@/hooks/use-actor-can-query", () => ({ useActorCanQuery: () => true }));
vi.mock("@/hooks/use-suite-capabilities", () => ({
  useSuiteCapabilities: () => ({ capabilities: {} }),
}));
vi.mock("../case-steps/use-case-tools", () => ({ useCaseTools: () => [] }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) => key === "eval-recorded-cases",
}));
vi.mock("@/lib/recording-writes", () => ({
  recordingWriteState: (id: string) => state.written(id),
}));
vi.mock("@/lib/apis/web/chat-history-api", () => ({
  getChatHistoryState: (args: unknown) => state.getState(args),
}));
vi.mock("@/lib/apis/session-case-api", () => ({
  proposeSessionCase: (args: unknown) => state.propose(args),
}));
// The live chat is the real Playground; here it only reports what it would.
vi.mock("@/components/evals/eval-live-chat-panel", () => ({
  EvalLiveChatPanel: (props: EvalLiveChatPanelProps) => {
    state.panel = props;
    return <div data-testid="live-chat">{props.initialPrompt}</div>;
  },
}));
vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: () => <div data-testid="recorded-session" />,
}));

const suite = {
  _id: "suite-1",
  name: "Flights booking",
  defaultPredicates: [],
  environment: { servers: ["flights"] },
  updatedAt: 1,
} as unknown as EvalSuite;
const storedCase: EvalCase = {
  _id: "case-1",
  testSuiteId: "suite-1",
  createdBy: "u1",
  title: "Book the cheapest flight",
  query: "Book it",
  models: [{ model: "gpt-5-nano", provider: "openai" }],
  runs: 2,
  expectedToolCalls: [],
  steps: [{ id: "p0", kind: "prompt", prompt: "Book it" }],
};
const proposal = {
  sessionId: "cs_doc",
  projectId: "project-1",
  case: {
    title: "Book it",
    steps: [
      { id: "prompt-1", kind: "prompt", prompt: "Book it" },
      {
        id: "check-1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "book_flight",
          args: { args: {}, argumentMatching: "partial" },
        },
      },
    ],
    inputAnswers: [{ tool: "book_flight", action: "accept", content: { passenger: "Ana" } }],
    toolApprovals: [{ tool: "book_flight", action: "approve", times: 1 }],
  },
  proposals: [{ stepId: "check-1", satisfied: true }],
  notes: [],
};
const typed: UIMessage = { id: "u1", role: "user", parts: [{ type: "text", text: "Book it" }] };
const storedDraft = () => renderHook(() => useSessionCaseDraft()).result.current;

function renderCase(testCaseId = "case-1") {
  const props = {
    suiteId: "suite-1",
    testCaseId,
    projectId: "project-1",
    readOnly: false,
    launchReview: { suite, hostNamesById: new Map() },
    onRunCase: vi.fn(),
    navigation: {
      toSuiteOverview: vi.fn(),
      toTestEdit: vi.fn(),
      toSuiteEdit: vi.fn(),
    },
  };
  renderWithProviders(<CaseStepsPage {...props} />);
  return props;
}

/** In pick mode, the author clicks an element in the app. */
function clickInApp(target: object, elementText?: string, promptIndex = 0) {
  act(() =>
    state.panel!.recorder!.onRecorderStep!({
      promptIndex,
      toolName: "search_flights",
      toolCallId: "call-1",
      step: { kind: "click", target },
      elementText,
    }),
  );
}

/** Record, then the author sends the prompt and the turn ends. */
async function recordATurn() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Record" }));
  expect(screen.getByTestId("live-chat")).toHaveTextContent("Book it");
  act(() => {
    state.panel!.onChatChange!([typed], "chat-1");
    state.panel!.onStreamingChange!(true);
    state.panel!.onStreamingChange!(false);
  });
  return user;
}

beforeEach(() => {
  delete storedCase.inputAnswers;
  delete storedCase.toolApprovals;
  state.update = vi.fn().mockResolvedValue(null);
  state.create = vi.fn().mockResolvedValue("case-new");
  state.written = vi.fn().mockResolvedValue("written");
  state.getState = vi.fn().mockResolvedValue({ ok: true, session: { _id: "cs_doc" } });
  state.propose = vi.fn().mockResolvedValue(proposal);
  state.panel = null;
  act(() => setSessionCaseDraft(null));
});

describe("Record in the steps editor", () => {
  it("records a run, adds a check by clicking in the app, and opens the proposal on Stop", async () => {
    const props = renderCase();
    const user = await recordATurn();
    expect(screen.getByText(/^Recording\. When you stop/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add check" }));
    clickInApp({ text: "$89" });
    await user.click(await screen.findByTestId("assert-pick-textVisible"));
    await user.type(screen.getByLabelText("Text to look for"), "$89");
    await user.click(screen.getByRole("button", { name: "Add assertion" }));
    expect(screen.getByText("1 check added")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect(props.navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "draft:session"),
    );
    expect(state.written).toHaveBeenCalledWith("chat-1");
    expect(state.getState).toHaveBeenCalledWith({ chatSessionId: "chat-1", projectId: "project-1" });
    expect(state.propose).toHaveBeenCalledWith({ sessionId: "cs_doc" });

    const draft = storedDraft()!;
    expect(draft).toMatchObject({ testCaseId: "case-1", origin: "recording", proposed: ["check-1"] });
    expect(draft.draft.title).toBe("Book the cheapest flight");
    expect(draft.draft.steps.map((step) => step.id)).toEqual([
      "prompt-1",
      "check-1",
      expect.stringMatching(/^wassert/),
    ]);
    expect(draft.draft.steps[2]).toMatchObject({
      kind: "assert",
      assertion: { kind: "textVisible", toolName: "search_flights", text: "$89" },
    });
    // Recording grades nothing and writes nothing until the review is saved.
    expect(props.onRunCase).not.toHaveBeenCalled();
    expect(state.update).not.toHaveBeenCalled();
    expect(state.create).not.toHaveBeenCalled();
  });

  it("locks the case while recording, without the managed-suite reason", async () => {
    renderCase();
    expect(
      await screen.findByRole("button", { name: "Book the cheapest flight" }),
    ).toBeInTheDocument();
    await recordATurn();
    expect(
      screen.queryByRole("button", { name: "Book the cheapest flight" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    expect(screen.queryByText(CI_OWNED_REASON_COPY)).toBeNull();
  });

  it("starts a Text visible check with the text of the element you clicked", async () => {
    renderCase();
    const user = await recordATurn();
    await user.click(screen.getByRole("button", { name: "Add check" }));
    // The locator names no text, so the field can only come from the click.
    clickInApp({ testId: "fare-row" }, "LA2045 · $412");
    await user.click(await screen.findByTestId("assert-pick-textVisible"));
    expect(screen.getByLabelText("Text to look for")).toHaveValue("LA2045 · $412");
    await user.click(screen.getByRole("button", { name: "Add assertion" }));
    expect(screen.getByText("1 check added")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(storedDraft()).not.toBeNull());
    expect(storedDraft()!.draft.steps[2]).toMatchObject({
      kind: "assert",
      assertion: { kind: "textVisible", toolName: "search_flights", text: "LA2045 · $412" },
    });
  });

  it("places a check after the typed prompt it followed, past a tool run by hand", async () => {
    const prompt = (id: string, text: string) => ({ id, kind: "prompt", prompt: text });
    state.propose = vi.fn().mockResolvedValue({
      ...proposal,
      case: { title: "Book it", steps: [prompt("prompt-1", "Find flights"), prompt("prompt-2", "Book it"), prompt("prompt-3", "Pay")] },
      proposals: [],
    });
    renderCase();
    const user = await recordATurn();
    const said = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
    act(() =>
      state.panel!.onChatChange!(
        [
          said("u1", "Find flights"),
          said("u2", renderUserContextText({ kind: "tool-run", subject: "search_flights", body: "{}" })),
          said("u3", "Book it"),
          said("u4", "Pay"),
        ],
        "chat-1",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Add check" }));
    // Clicked in the app while "Book it", the third user message, ran.
    clickInApp({ testId: "fare-row" }, "LA2045", 2);
    await user.click(await screen.findByTestId("assert-pick-textVisible"));
    await user.click(screen.getByRole("button", { name: "Add assertion" }));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(storedDraft()).not.toBeNull());
    expect(storedDraft()!.draft.steps.map((step) => step.id)).toEqual([
      "prompt-1",
      "prompt-2",
      expect.stringMatching(/^wassert/),
      "prompt-3",
    ]);
  });

  it("keeps recording when the last turn isn't written yet", async () => {
    state.written = vi.fn().mockResolvedValue("waiting");
    const props = renderCase();
    const user = await recordATurn();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(
      await screen.findByText("The last turn hasn't been saved yet. Wait a moment, then stop again."),
    ).toBeInTheDocument();
    expect(screen.getByText("Recording")).toBeInTheDocument();
    expect(state.propose).not.toHaveBeenCalled();
    expect(props.navigation.toTestEdit).not.toHaveBeenCalled();
  });

  it("builds no case from a recording that lost some of its clicks or answers", async () => {
    state.written = vi.fn().mockResolvedValue("lost");
    const props = renderCase();
    const user = await recordATurn();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(
      await screen.findByText("Some clicks or answers from this run weren't saved. Record it again to build the case."),
    ).toBeInTheDocument();
    expect(state.propose).not.toHaveBeenCalled();
    expect(props.navigation.toTestEdit).not.toHaveBeenCalled();
    // Stopping again can't fix it, so the recording ends and Record starts a new one.
    expect(screen.queryByTestId("live-chat")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(screen.getByTestId("live-chat")).toBeInTheDocument();
    expect(screen.queryByText(/weren't saved/)).toBeNull();
  });

  it("waits for a running turn to end before it stops", async () => {
    renderCase();
    const user = await recordATurn();
    act(() => state.panel!.onStreamingChange!(true));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(screen.getByText("Stopping after this turn")).toBeInTheDocument();
    expect(state.written).not.toHaveBeenCalled();
    act(() => state.panel!.onStreamingChange!(false));
    await waitFor(() => expect(state.propose).toHaveBeenCalledOnce());
  });

  it("saves the reviewed recording over the saved case", async () => {
    act(() =>
      setSessionCaseDraft({
        sessionId: "cs_doc",
        projectId: "project-1",
        suiteId: "suite-1",
        serverNames: ["flights"],
        origin: "recording",
        testCaseId: "case-1",
        proposed: ["check-1"],
        notes: [],
        draft: {
          title: "Book the cheapest flight",
          runs: 2,
          scenario: "",
          expectedOutput: "",
          toolsChoice: "tools",
          stashedTools: [],
          steps: proposal.case.steps as never,
          inputAnswers: proposal.case.inputAnswers as never,
          toolApprovals: proposal.case.toolApprovals as never,
        },
      }),
    );
    const props = renderCase("draft:session");
    await screen.findByText("Built from your recording. Proposed checks pass on this run and are saved with the case unless you remove them.");
    expect(screen.queryByLabelText("Suite")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Save case" }));
    await waitFor(() => expect(state.update).toHaveBeenCalledOnce());
    expect(state.update.mock.lastCall![0]).toMatchObject({
      testCaseId: "case-1",
      inputAnswers: proposal.case.inputAnswers,
      toolApprovals: proposal.case.toolApprovals,
    });
    expect(state.update.mock.lastCall![0]).not.toHaveProperty("source");
    expect(state.create).not.toHaveBeenCalled();
    expect(props.navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-1", { replace: true });
  });

  it("clears the saved case's replies and approvals when the recording has none", async () => {
    Object.assign(storedCase, {
      inputAnswers: proposal.case.inputAnswers,
      toolApprovals: proposal.case.toolApprovals,
    });
    act(() =>
      setSessionCaseDraft({
        sessionId: "cs_doc",
        projectId: "project-1",
        suiteId: "suite-1",
        serverNames: ["flights"],
        origin: "recording",
        testCaseId: "case-1",
        proposed: [],
        notes: [],
        draft: {
          title: "Book the cheapest flight",
          runs: 2,
          scenario: "",
          expectedOutput: "",
          toolsChoice: "tools",
          stashedTools: [],
          steps: proposal.case.steps as never,
        },
      }),
    );
    renderCase("draft:session");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Save case" }));
    await waitFor(() => expect(state.update).toHaveBeenCalledOnce());
    expect(state.update.mock.lastCall![0]).toMatchObject({
      testCaseId: "case-1",
      inputAnswers: null,
      toolApprovals: null,
    });
  });
});
