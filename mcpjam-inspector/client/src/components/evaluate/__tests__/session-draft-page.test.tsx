import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  renderHook,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/test";
import type { EvalSuite } from "@/components/evals/types";
import { CaseStepsPage } from "../case-steps/case-steps-page";
import {
  setSessionCaseDraft,
  useSessionCaseDraft,
  type SessionCaseDraft,
} from "../case-steps/session-draft-store";

const storedDraft = () => renderHook(() => useSessionCaseDraft()).result.current;

const state = vi.hoisted(() => ({ create: vi.fn(), chatFails: false }));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useQueries: (requests: Record<string, unknown>) =>
    requests.result ? { result: suite } : {},
  useQuery: (name: string, args?: unknown) => {
    if (args === "skip") return undefined;
    if (name === "testSuites:getTestSuite") return suite;
    if (name === "testSuites:getTestSuitesOverview")
      return [{ suite }, { suite: { ...suite, _id: "suite-2", name: "Smoke tests" } }];
    return [];
  },
  useMutation: (name: string) =>
    name === "testSuites:createTestCase" ? state.create : vi.fn(),
}));
vi.mock("@/hooks/use-actor-can-query", () => ({ useActorCanQuery: () => true }));
vi.mock("@/hooks/use-suite-capabilities", () => ({
  useSuiteCapabilities: () => ({ capabilities: {} }),
}));
vi.mock("../case-steps/use-case-tools", () => ({ useCaseTools: () => [] }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("posthog-js/react", () => ({ useFeatureFlagEnabled: () => false }));
vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: ({ threadId }: { threadId: string }) => {
    if (state.chatFails) throw new Error("the chat could not render");
    return <div data-testid="recorded-session">{threadId}</div>;
  },
}));
// Radix Select needs a pointer dance jsdom can't do; items become buttons.
vi.mock("@mcpjam/design-system/select", async () => {
  const React = await import("react");
  const Pick = React.createContext<(value: string) => void>(() => {});
  return {
    Select: ({ onValueChange, children }: { onValueChange: (value: string) => void; children: ReactNode }) => (
      <Pick.Provider value={onValueChange}>{children}</Pick.Provider>
    ),
    SelectTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SelectItem: ({ value, children }: { value: string; children: ReactNode }) => {
      const pick = React.useContext(Pick);
      return (
        <button type="button" onClick={() => pick(value)}>
          {children}
        </button>
      );
    },
  };
});

const suite = {
  _id: "suite-1",
  name: "Flights booking",
  defaultPredicates: [{ type: "noToolErrors" }],
  judgeConfig: { goalCompletion: { enabled: false } },
  environment: { servers: ["flights"] },
  updatedAt: 1,
} as unknown as EvalSuite;

const session: SessionCaseDraft = {
  sessionId: "cs_1",
  projectId: "project-1",
  suiteId: "suite-1",
  serverNames: ["flights"],
  origin: "chat",
  proposed: ["check-1", "check-2"],
  notes: ["One click had no element to target, so it was left out."],
  draft: {
    title: "Book the cheapest flight",
    runs: 1,
    scenario: "",
    expectedOutput: "",
    toolsChoice: "tools",
    stashedTools: [],
    steps: [
      { id: "p1", kind: "prompt", prompt: "Book the cheapest flight" },
      {
        id: "check-1",
        kind: "assert",
        assertion: {
          type: "toolCalledWith",
          toolName: "search_flights",
          args: { args: { to: "CUZ" }, argumentMatching: "partial" },
        },
      },
      {
        id: "check-2",
        kind: "assert",
        assertion: {
          type: "approvalDecided",
          server: "flights",
          toolName: "book_flight",
          decision: "approved",
        },
      },
    ],
    inputAnswers: [
      { server: "flights", tool: "book_flight", action: "accept", content: { passenger: "Ana Torres" } },
    ],
    toolApprovals: [{ server: "flights", tool: "book_flight", action: "approve", times: 1 }],
  },
};

function renderDraft(suiteId = "suite-1") {
  const navigation = {
    toSuiteOverview: vi.fn(),
    toTestEdit: vi.fn(),
    toSuiteEdit: vi.fn(),
  };
  const { unmount } = renderWithProviders(
    <CaseStepsPage
      suiteId={suiteId}
      testCaseId="draft:session"
      projectId="project-1"
      readOnly={false}
      launchReview={{ suite, hostNamesById: new Map() }}
      navigation={navigation}
    />,
  );
  return { ...navigation, unmount };
}

beforeEach(() => {
  state.chatFails = false;
  state.create = vi.fn().mockResolvedValue("case-new");
  act(() => setSessionCaseDraft(session));
});

describe("CaseStepsPage for a case proposed from a session", () => {
  it("marks each proposed check as passing on the recording and removes one in a click", async () => {
    renderDraft();
    await screen.findByTestId("case-steps-editor");
    expect(screen.getByText("2 proposed checks")).toBeInTheDocument();
    expect(screen.getAllByText("Proposed")).toHaveLength(2);
    expect(screen.getAllByLabelText("Passes on the recorded run.")).toHaveLength(2);
    expect(screen.getByText(session.notes[0])).toBeInTheDocument();
    expect(screen.getByTestId("recorded-session")).toHaveTextContent("cs_1");

    const [first] = screen.getAllByRole("button", { name: /Remove proposed check/ });
    await userEvent.setup().click(first);
    expect(screen.getByText("1 proposed check")).toBeInTheDocument();
    expect(screen.getAllByText("Proposed")).toHaveLength(1);
  });

  it("saves the draft's steps, replies and approvals, less what the author removed", async () => {
    const navigation = renderDraft();
    const user = userEvent.setup();
    const replies = (await screen.findByRole("heading", { name: "Replies and approvals" })).closest("section")!;
    expect(within(replies).getByText("Ana Torres", { exact: false })).toBeInTheDocument();
    await user.click(within(replies).getByRole("button", { name: /Options for approve book_flight/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await user.click(screen.getAllByRole("button", { name: /Remove proposed check/ })[1]);
    await user.click(screen.getByRole("button", { name: "Save case" }));

    await waitFor(() => expect(state.create).toHaveBeenCalledOnce());
    const body = state.create.mock.lastCall![0];
    expect(body).toMatchObject({
      suiteId: "suite-1",
      title: "Book the cheapest flight",
      inputAnswers: session.draft.inputAnswers,
      toolApprovals: [],
    });
    expect(body.source).toStrictEqual({ chatSessionId: "cs_1" });
    expect(body.steps.map((step: { id: string }) => step.id)).toEqual(["p1", "check-1"]);
    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-1", "case-new", { replace: true });
    expect(storedDraft()).toBeNull();
  });

  it("saves the selected source and edited steps after moving the draft to another suite", async () => {
    act(() => setSessionCaseDraft({ ...session, origin: "session", promptIndex: 0 }));
    const navigation = renderDraft();
    const user = userEvent.setup();
    await screen.findByTestId("case-steps-editor");
    await user.click(screen.getAllByRole("button", { name: /Remove proposed check/ })[0]);
    await user.click(screen.getByRole("button", { name: "Smoke tests" }));
    expect(navigation.toTestEdit).toHaveBeenCalledWith("suite-2", "draft:session", { replace: true });
    navigation.unmount();
    renderDraft("suite-2");
    await user.click(await screen.findByRole("button", { name: "Save case" }));
    await waitFor(() => expect(state.create).toHaveBeenCalledOnce());
    const body = state.create.mock.lastCall![0];
    expect(body.suiteId).toBe("suite-2");
    expect(body.source).toEqual({ chatSessionId: "cs_1", promptIndex: 0 });
    expect(body.steps.map((step: { id: string }) => step.id)).toEqual(["p1", "check-2"]);
  });

  it.each([
    { sessionId: "cs_1", promptIndex: 0 },
    { sessionId: "cs_2", promptIndex: undefined },
  ])("keeps the visible steps with a replacement source %j in the same suite", async (source) => {
    const user = userEvent.setup();
    renderDraft();
    expect(await screen.findByRole("textbox", { name: "Test case title" })).toHaveValue(session.draft.title);
    await user.click(screen.getAllByRole("button", { name: /Remove proposed check/ })[0]);

    const step = { id: "p2", kind: "prompt", prompt: "Find a different flight" } as const;
    act(() => setSessionCaseDraft({
      ...session,
      ...source,
      draft: { ...session.draft, title: step.prompt, steps: [step, session.draft.steps[1]] },
    }));

    expect(screen.getByRole("textbox", { name: "Test case title" })).toHaveValue(step.prompt);
    await user.click(screen.getByRole("button", { name: "Save case" }));
    await waitFor(() => expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        suiteId: "suite-1",
        title: step.prompt,
        steps: [step, session.draft.steps[1]],
        source: {
          chatSessionId: source.sessionId,
          ...(source.promptIndex === undefined ? {} : { promptIndex: source.promptIndex }),
        },
      }),
    ));
  });

  it("does not clear a replacement draft when the previous save finishes", async () => {
    const { promise, resolve } = Promise.withResolvers<string>();
    state.create.mockReturnValueOnce(promise);
    const navigation = renderDraft();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Save case" }));
    expect(state.create).toHaveBeenCalledOnce();

    const next = { ...session, sessionId: "cs_2" };
    act(() => setSessionCaseDraft(next));
    await act(async () => resolve("case-old"));

    expect(navigation.toTestEdit).not.toHaveBeenCalled();
    expect(storedDraft()).toBe(next);
    expect(screen.getByTestId("recorded-session")).toHaveTextContent("cs_2");
  });

  it.each(["Suite settings", "Edit in suite settings", "Open suite settings"])(
    "does not leave a second draft when %s is clicked during a save",
    async (name) => {
      act(() => setSessionCaseDraft({ ...session, serverNames: ["flights", "trips"] }));
      const { promise, resolve } = Promise.withResolvers<string>();
      state.create.mockReturnValueOnce(promise);
      const navigation = renderDraft();
      const user = userEvent.setup();
      if (name === "Open suite settings") {
        await user.click(await screen.findByRole("button", { name: /^No tool errors/ }));
      }
      const settings = await screen.findByRole("button", { name });
      expect(settings).toBeEnabled();

      await user.click(screen.getByRole("button", { name: "Save case" }));
      expect(state.create).toHaveBeenCalledOnce();
      const disabledWhileSaving = settings.matches(":disabled");
      await user.click(settings);
      await act(async () => resolve("case-new"));

      expect(navigation.toSuiteEdit).not.toHaveBeenCalled();
      expect(navigation.toTestEdit).toHaveBeenCalledExactlyOnceWith(
        "suite-1", "case-new", { replace: true },
      );
      expect(storedDraft()).toBeNull();
      expect(disabledWhileSaving).toBe(true);
    },
  );

  it("keeps the draft open and restores settings navigation when the backend refuses its source", async () => {
    act(() => setSessionCaseDraft({ ...session, serverNames: ["flights", "trips"] }));
    state.create.mockRejectedValue(
      Object.assign(new Error("Server Error"), {
        data: { message: "ChatSession not found or unauthorized" },
      }),
    );
    const navigation = renderDraft();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Save case" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save case" })).toBeEnabled());

    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ source: { chatSessionId: "cs_1" } }),
    );
    expect(navigation.toTestEdit).not.toHaveBeenCalled();
    expect(storedDraft()?.sessionId).toBe("cs_1");
    expect(screen.getByRole("button", { name: "Suite settings" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Edit in suite settings" }));
    expect(navigation.toSuiteEdit).toHaveBeenCalledExactlyOnceWith(
      "suite-1", undefined, "evaluators",
    );
  });

  it("keeps the edits when the author leaves for suite settings", async () => {
    act(() => setSessionCaseDraft({ ...session, serverNames: ["flights", "trips"] }));
    const navigation = renderDraft();
    const user = userEvent.setup();
    await screen.findByTestId("case-steps-editor");
    await user.click(screen.getAllByRole("button", { name: /Remove proposed check/ })[0]);
    await user.click(screen.getByRole("button", { name: "Suite settings" }));
    expect(navigation.toSuiteEdit).toHaveBeenCalledWith("suite-1", undefined, undefined);
    expect(storedDraft()?.draft.steps.map((step) => step.id)).toEqual(["p1", "check-2"]);
  });

  it("names a draft from chat history as built from a saved chat", async () => {
    act(() => setSessionCaseDraft({ ...session, origin: "session" }));
    renderDraft();
    expect(await screen.findByText(/^Built from a saved chat\./)).toBeInTheDocument();
    expect(screen.getByText("From a saved chat")).toBeInTheDocument();
  });

  it("tells the author they can still edit and save when the chat fails to show", async () => {
    state.chatFails = true;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderDraft();
      expect(
        await screen.findByText("Couldn't show the chat. You can still edit and save the draft."),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save case" })).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("says when the draft is gone", async () => {
    act(() => setSessionCaseDraft(null));
    renderDraft();
    expect(await screen.findByText(/This draft is no longer open/)).toBeInTheDocument();
  });
});
