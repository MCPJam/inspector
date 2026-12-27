import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The session viewer's judge section. Auto-runs when policy allows and no verdict exists;
 * completed → shared verdict card + Re-judge; failed → "Ungraded" +
 * Retry; running/pending → judging placeholder. Invokes
 * the automatic request for automatic grading and the forced request only for
 * explicit Grade or Re-grade actions.
 */
const { requestJudgeMock, requestAutomaticJudgeMock, checkRunsMock, toastMock, useQueriesMock } = vi.hoisted(() => ({
  requestJudgeMock: vi.fn().mockResolvedValue(null),
  useQueriesMock: vi.fn((_requests: unknown): Record<string, unknown> => ({})),
  requestAutomaticJudgeMock: vi.fn().mockResolvedValue({ ok: true }),
  checkRunsMock: vi.fn(),
  toastMock: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useQueries: useQueriesMock,
  useAction: (action: unknown) => {
    const actionPath =
      action && typeof action === "object"
        ? Reflect.get(action, Symbol.for("functionName"))
        : undefined;
    return actionPath === "swarmJudge:requestSwarmSessionAutomaticJudge"
      ? requestAutomaticJudgeMock
      : requestJudgeMock;
  },
  useQuery: (query: unknown, args: unknown) => {
    const path =
      query && typeof query === "object"
        ? Reflect.get(query, Symbol.for("functionName"))
        : undefined;
    if (path === "journeyRuns:getJourneyRun" && args !== "skip") {
      expect(args).toEqual({ runId: "run-1" });
      return { snapshot: { goal: "Return the ticket reference exactly as written." } };
    }
    return path === "chatSessionChecks:getCheckRunsForSession" && args !== "skip"
      ? checkRunsMock(args)
      : undefined;
  },
}));
vi.mock("sonner", () => ({ toast: toastMock }));

// Heavy transitive deps of ShareUsageThreadDetail — stubbed; only
// SwarmJudgeSection renders in these tests.
vi.mock("@mcpjam/chat-ui", () => ({ ReadOnlyTranscript: () => null }));
vi.mock("@/components/evals/trace-viewer-adapter", () => ({
  adaptTraceToUiMessages: () => [],
  snapshotsToTraceWidgetSnapshots: () => [],
}));
vi.mock("@/components/evals/trace-viewer", () => ({ TraceViewer: () => null }));
vi.mock("@/components/evals/browser-artifacts-view", () => ({
  BrowserArtifactsView: () => null,
}));
vi.mock("@/components/evals/trace-view-mode-tabs", () => ({
  ChatTraceViewModeHeaderBar: () => null,
}));
vi.mock("@/hooks/useSharedChatThreads", () => ({
  useSharedChatThread: () => ({ thread: null }),
  useSharedChatWidgetSnapshots: () => ({ snapshots: [] }),
  useSharedChatTurnTraces: () => ({ traces: [] }),
  useSessionBrowserArtifacts: () => ({ artifacts: [] }),
}));
vi.mock("@/components/scenarios/session-readiness", () => ({
  SessionInsightBar: () => null,
}));

import { isNotGradeableSwarmSessionError } from "../ShareUsageThreadDetail";
import { SwarmJudgeSection } from "../swarm-judge-section";

describe("SwarmJudgeSection", () => {
  it("shows the full goal and saved reason with a Regrade action", async () => {
    render(
      <SwarmJudgeSection
        threadId="session-1"
        journeyRunId="run-1"
        goalScore={{ status: "completed", score: 0.9, passed: true, reason: "Matched the expected output." }}
        compact
      />,
    );
    expect(screen.queryByText("Matched the expected output.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Goal score.*90%.*Goal met/i }));
    expect(screen.getByRole("heading", { name: "Goal" })).toBeVisible();
    expect(screen.getByText("Return the ticket reference exactly as written.")).toBeVisible();
    expect(screen.getByText("Matched the expected output.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Regrade" }));
    await waitFor(() => expect(requestJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" }));
  });

  it.each([
    { followupCredit: 100, display: 'Met · Add the tag "weekend-kit"' },
    { followupCredit: 0, display: "Not met · Verify the resulting tags" },
    { followupCredit: 25, display: "Partially met · Verify the resulting tags" },
  ])("shows one readable finding when verification earns $followupCredit%", async ({
    followupCredit,
    display,
  }) => {
    const reason = [
      `${JSON.stringify('Add the tag "weekend-kit"')} earned 100% credit (spans[7], spans[10]).`,
      `"Verify the resulting tags" earned ${followupCredit}% credit (spans[10], messages[9]).`,
      '"Go ahead" earned 100% credit (messages[0]).',
      '"you have my permission" earned 100% credit (messages[0]).',
    ].join(" ");
    const { container } = render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          generationId: "sched:current",
          score: followupCredit === 100 ? 1 : 0.7,
          passed: true,
          reason,
        }}
      />,
    );

    expect(screen.getByText(display)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Expand judge reason" }),
    );
    expect(screen.getByText(display)).toBeVisible();
    expect(container.textContent).not.toMatch(
      /spans\[|messages\[|earned|Go ahead|have my permission/,
    );
    expect(screen.getByText(/meets goal/i)).toBeVisible();
  });

  it("keeps the objective-mode badge without exposing an unlabeled finding", () => {
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          generationId: "sched:current",
          score: 0.85,
          passed: true,
          reason:
            "no rubric — Recorded request finding 1 earned 100% credit (spans[0]).",
        }}
      />,
    );

    expect(screen.getByText("no expected output")).toBeVisible();
    expect(
      screen.queryByText(/recorded request finding/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Expand judge reason" }),
    ).not.toBeInTheDocument();
  });

  it("explains unmatched references for only the current attempt with no citations list", () => {
    checkRunsMock.mockReturnValue([
      {
        checkRunId: "swarm_judge:session-1:sched:current",
        runKind: "judge",
        status: "failed",
        swarmPartialFindings: {
          outcome: "partial",
          reasonCodes: ["missing_source_clause", "unmatched_criterion"],
          findings: [],
        },
      },
    ]);
    const { rerender } = render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", generationId: "sched:current" }}
      />,
    );
    expect(screen.getByText("Ungraded")).toBeVisible();
    expect(
      screen.getByText(
        /couldn’t match this attempt’s answer to the saved goal/,
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/Criteria with cited evidence/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(requestJudgeMock).not.toHaveBeenCalled();
    rerender(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", generationId: "sched:retry" }}
      />,
    );
    expect(
      screen.queryByText(/couldn’t match this attempt’s answer/),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/couldn’t produce a grade/)).toBeVisible();
  });

  it("explains an unresolved App relationship separately from receiving-tool lookup", () => {
    checkRunsMock.mockReturnValue([
      {
        checkRunId: "swarm_judge:session-1:sched:current",
        runKind: "judge",
        status: "failed",
        swarmPartialFindings: {
          outcome: "partial",
          reasonCodes: ["unresolved_relationship"],
          findings: [],
        },
      },
    ]);
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", generationId: "sched:current" }}
      />,
    );
    expect(
      screen.getByText(
        /couldn’t verify that the required App follow-up led to the receiving call/,
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/Criteria with cited evidence/),
    ).not.toBeInTheDocument();
  });

  afterEach(() => {
    requestJudgeMock.mockReset().mockResolvedValue(null);
    requestAutomaticJudgeMock.mockReset().mockResolvedValue({ ok: true });
    checkRunsMock.mockReset();
    toastMock.error.mockClear();
    useQueriesMock.mockReset().mockReturnValue({});
  });

  it("shows supported citations for the active ungraded check", async () => {
    checkRunsMock.mockReturnValue([
      {
        checkRunId: "swarm_judge:session-1:sched:current",
        runKind: "judge",
        status: "failed",
        swarmPartialFindings: {
          outcome: "partial",
          reasonCodes: ["unresolved_receiver"],
          findings: [
            {
              criterion: "Open App A",
              citations: [{ section: "spans", index: 0 }],
            },
            {
              criterion: "Dispatch App B once",
              citations: [
                { section: "spans", index: 8 },
                { section: "clientDecisions", index: 1 },
              ],
            },
          ],
        },
      },
    ]);
    const { rerender } = render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", generationId: "sched:current" }}
      />,
    );
    expect(checkRunsMock).toHaveBeenCalledWith({ chatSessionId: "session-1" });
    expect(screen.getByText("Ungraded")).toBeVisible();
    expect(
      screen.getByText(/the judge couldn’t verify which tool call received the handoff/i),
    ).toBeVisible();
    await userEvent.click(screen.getByText("Criteria with cited evidence (2)"));
    expect(screen.getByText("Open App A")).toBeVisible();
    expect(screen.getByText("spans[0]")).toBeVisible();
    expect(screen.getByText("Dispatch App B once")).toBeVisible();
    expect(screen.getByText("spans[8], clientDecisions[1]")).toBeVisible();
    expect(requestAutomaticJudgeMock).not.toHaveBeenCalled();

    rerender(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", generationId: "sched:retry" }}
      />,
    );
    expect(screen.getByText("Ungraded")).toBeVisible();
    expect(screen.getByText(/the judge couldn’t produce a grade/i)).toBeVisible();
    expect(screen.queryByText("Criteria with cited evidence (2)")).not.toBeInTheDocument();
    expect(screen.queryByText("Open App A")).not.toBeInTheDocument();
  });

  it("enabled automatic policy → invokes the judge action on mount", async () => {
    let resolveJudge: ((value: unknown) => void) | undefined;
    requestAutomaticJudgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveJudge = resolve;
        })
    );
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
    });
    expect(
      screen.getByText(/Judging against the journey goal/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^grade$/i })).not.toBeInTheDocument();
    resolveJudge?.(null);
  });

  it("disabled automatic policy does not request a grade on mount", () => {
    render(<SwarmJudgeSection threadId="session-1" automatic={false} />);

    expect(requestAutomaticJudgeMock).not.toHaveBeenCalled();
    expect(requestJudgeMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^grade$/i })).toBeInTheDocument();
  });

  it("keeps an explicit grade action available when automatic policy is disabled", async () => {
    const user = userEvent.setup();
    render(<SwarmJudgeSection threadId="session-1" automatic={false} />);

    await user.click(screen.getByRole("button", { name: /^grade$/i }));
    expect(requestJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
  });

  it.each([
    [
      "not_gradeable",
      "This session isn’t ready for grading.",
    ],
    ["disabled", "Manual grading is disabled for all sessions."],
    [
      "already_running",
      "Grading is already running for this session.",
    ],
    ["failed", "Couldn't grade this session. Try grading it again."],
  ])("shows plain feedback for manual result %s", async (reason, message) => {
    const user = userEvent.setup();
    requestJudgeMock.mockResolvedValueOnce({ ok: false, reason });
    render(<SwarmJudgeSection threadId="session-1" automatic={false} />);

    await user.click(screen.getByRole("button", { name: /^grade$/i }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    if (reason !== "not_gradeable") {
      expect(screen.getByRole("alert")).toHaveTextContent(
        reason === "disabled"
          ? "Manual grading is disabled"
          : reason === "already_running"
            ? "Grading is already running"
            : "Couldn't finish grading this session. Retry.",
      );
      expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    }
  });

  it("keeps a completed verdict visible when a manual re-grade is declined", async () => {
    const user = userEvent.setup();
    requestJudgeMock.mockResolvedValueOnce({ ok: false, reason: "failed" });
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          score: 0.85,
          passed: true,
          reason: "Previously saved result",
        }}
      />,
    );

    await user.click(
      screen.getByTitle("Re-run the judge on this session"),
    );

    expect(
      await screen.findByText(
        "Couldn't grade this session. Try grading it again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't finish grading this session. Retry.",
    );
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByText("Previously saved result")).toBeInTheDocument();
    expect(screen.getByText("85%")).toBeInTheDocument();
  });

  it("blocks a second saved-failure retry click while the first request is pending", async () => {
    let resolveJudge: ((value: unknown) => void) | undefined;
    requestJudgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveJudge = resolve;
        }),
    );
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed" }}
      />,
    );
    const retry = screen.getByRole("button", { name: /^retry$/i });

    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });

    expect(requestJudgeMock).toHaveBeenCalledTimes(1);
    expect(requestJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(retry).toBeDisabled();

    await act(async () => {
      resolveJudge?.({ ok: true, score: {} });
      await Promise.resolve();
    });

    expect(retry).not.toBeDisabled();
  });

  it("keeps pending manual gates scoped to their session across a switch", async () => {
    const resolveJudge = new Map<string, (value: unknown) => void>();
    requestJudgeMock.mockImplementation(
      ({ sessionId }: { sessionId: string }) =>
        new Promise((resolve) => resolveJudge.set(sessionId, resolve)),
    );
    const { rerender } = render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed" }}
      />,
    );
    const firstRetry = screen.getByRole("button", { name: /^retry$/i });
    act(() => {
      fireEvent.click(firstRetry);
    });
    expect(firstRetry).toBeDisabled();

    rerender(
      <SwarmJudgeSection
        threadId="session-2"
        goalScore={{ status: "failed" }}
      />,
    );
    const secondRetry = screen.getByRole("button", { name: /^retry$/i });
    expect(secondRetry).not.toBeDisabled();
    act(() => {
      fireEvent.click(secondRetry);
    });

    expect(requestJudgeMock).toHaveBeenCalledTimes(2);
    expect(secondRetry).toBeDisabled();

    await act(async () => {
      resolveJudge.get("session-1")?.({ ok: true, score: {} });
      await Promise.resolve();
    });
    expect(secondRetry).toBeDisabled();

    await act(async () => {
      resolveJudge.get("session-2")?.({ ok: true, score: {} });
      await Promise.resolve();
    });
    await waitFor(() => expect(secondRetry).not.toBeDisabled());
  });

  it("an explicit not_gradeable result is a quiet skip", async () => {
    requestAutomaticJudgeMock.mockResolvedValueOnce({
      ok: false,
      reason: "not_gradeable",
    });
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    await waitFor(() => {
      expect(
        screen.getByText(/This session isn’t ready for grading/)
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Judging against the journey goal/)
    ).not.toBeInTheDocument();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("the legacy ConvexError skip is quiet too", async () => {
    requestAutomaticJudgeMock.mockRejectedValueOnce(
      new Error("This session is not a gradeable swarm session")
    );
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    await waitFor(() => {
      expect(screen.getByText(/This session isn’t ready for grading/)).toBeInTheDocument();
    });
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("an unexpected auto-run error shows retryable feedback without provider details", async () => {
    requestAutomaticJudgeMock.mockRejectedValueOnce(
      new Error("private provider detail"),
    );
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    expect(
      await screen.findByText("Couldn't start automatic grading for this session."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Automatic grading couldn't start",
    );
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("private provider detail")).not.toBeInTheDocument();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("shows retryable ErrorCard feedback for a disabled automatic request", async () => {
    requestAutomaticJudgeMock.mockResolvedValueOnce({
      ok: false,
      reason: "disabled",
    });
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Automatic grading is disabled",
    );
    expect(screen.getByText("Automatic grading is disabled for this session.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(requestJudgeMock).not.toHaveBeenCalled();
  });

  it("does not fall back to the forced action when the automatic endpoint is missing", async () => {
    const user = userEvent.setup();
    requestAutomaticJudgeMock.mockRejectedValueOnce(new Error("unknown action"));
    render(<SwarmJudgeSection threadId="session-1" automatic />);

    expect(
      await screen.findByText("Couldn't start automatic grading for this session."),
    ).toBeInTheDocument();
    expect(requestJudgeMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledTimes(2);
    });
    expect(requestJudgeMock).not.toHaveBeenCalled();
  });

  it("completed → verdict card with score/reason + a Re-judge affordance", async () => {
    const user = userEvent.setup();
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          score: 0.82,
          passed: true,
          reason: "accomplished the goal",
        }}
      />
    );
    expect(screen.getByText("82%")).toBeInTheDocument();
    expect(screen.getByText(/meets goal/)).toBeInTheDocument();
    expect(screen.getByText(/accomplished the goal/)).toBeInTheDocument();

    await user.click(screen.getByTitle("Re-run the judge on this session"));
    expect(requestJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
  });

  it("completed verdict shows what the judge saw for its grade", () => {
    useQueriesMock.mockReturnValue({
      summary: { messageCount: 2, toolResultCount: 1, screenshotCount: 0, revision: "grade" },
    });
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          generationId: "sched:current",
          score: 0.82,
          passed: true,
          reason: "accomplished the goal",
        }}
      />,
    );
    expect(useQueriesMock).toHaveBeenCalledWith({
      summary: expect.objectContaining({
        args: { source: { sessionId: "session-1", generationId: "sched:current" } },
      }),
    });
    expect(screen.getByText("What the judge saw")).toBeVisible();
  });

  it("failed → 'Ungraded' + error + Retry invoking the action", async () => {
    const user = userEvent.setup();
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", error: "spend_cap_exceeded" }}
      />
    );
    expect(screen.getByText("Ungraded")).toBeInTheDocument();
    expect(
      screen.getByText(/the judge couldn’t produce a grade/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(requestJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
  });

  it("a completed record with malformed passed renders nothing (never a bogus verdict)", () => {
    const { container } = render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "completed",
          score: 0.9,
          passed: "yes" as unknown as boolean,
        }}
      />
    );
    expect(container.textContent).not.toMatch(/below threshold|meets goal/);
  });

  it("running → judging placeholder, no controls", () => {
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "running" }}
      />
    );
    expect(
      screen.getByText(/Judging against the journey goal/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("ignores a judge request that resolves after the reader switched sessions", async () => {
    let rejectFirst: ((reason: unknown) => void) | undefined;
    requestAutomaticJudgeMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        })
    );
    const { rerender } = render(
      <SwarmJudgeSection threadId="session-1" automatic />
    );
    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
    });

    // Move to another session, then let the FIRST request fail.
    requestAutomaticJudgeMock.mockResolvedValueOnce({
      ok: false,
      reason: "not_gradeable",
    });
    rerender(<SwarmJudgeSection threadId="session-2" automatic />);
    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledWith({ sessionId: "session-2" });
    });
    rejectFirst?.(new Error("stale judge failure"));

    // The new session's state stands — no error banner from the old request.
    await waitFor(() => {
      expect(
        screen.queryByText(/stale judge failure/)
      ).not.toBeInTheDocument();
    });
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("ignores a superseded request for the session the reader came back to", async () => {
    // Leaving session-1 and returning starts a SECOND request for the SAME id.
    // Matching on the session id alone cannot tell the two apart, so the
    // abandoned first request would land on the second one's state.
    let resolveFirst: ((value: unknown) => void) | undefined;
    requestAutomaticJudgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    const { rerender } = render(
      <SwarmJudgeSection threadId="session-1" automatic />,
    );
    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledWith({ sessionId: "session-1" });
    });

    // Away…
    requestAutomaticJudgeMock.mockResolvedValueOnce({
      ok: false,
      reason: "not_gradeable",
    });
    rerender(<SwarmJudgeSection threadId="session-2" automatic />);
    await waitFor(() => {
      expect(requestAutomaticJudgeMock).toHaveBeenCalledWith({ sessionId: "session-2" });
    });

    // …and back. This request never settles, so the section stays judging.
    requestAutomaticJudgeMock.mockImplementationOnce(() => new Promise(() => {}));
    rerender(<SwarmJudgeSection threadId="session-1" automatic />);
    await waitFor(() => {
      expect(
        screen.getByText(/Judging against the journey goal/)
      ).toBeInTheDocument();
    });

    // The abandoned first request reports "not gradeable" — it must not
    // replace the live request's placeholder.
    await act(async () => {
      resolveFirst?.(null);
    });
    expect(screen.queryByText(/This session isn’t ready for grading/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Judging against the journey goal/)
    ).toBeInTheDocument();
  });

  it("isNotGradeableSwarmSessionError matches the Convex payload and the message", () => {
    expect(
      isNotGradeableSwarmSessionError(
        new Error("This session is not a gradeable swarm session")
      )
    ).toBe(true);
    expect(
      isNotGradeableSwarmSessionError({
        data: "This session is not a gradeable swarm session",
      })
    ).toBe(true);
    expect(isNotGradeableSwarmSessionError(new Error("OPENROUTER"))).toBe(
      false
    );
  });

  it("a rerun failure is retryable without a duplicate toast", async () => {
    requestJudgeMock.mockRejectedValueOnce(new Error("nope"));
    const user = userEvent.setup();
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{ status: "failed", error: "x" }}
      />
    );
    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(
      await screen.findByText(
        "Couldn't grade this session. Try grading it again.",
      ),
    ).toBeInTheDocument();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("hides Retry and explains how to fix goals with too many parts", () => {
    checkRunsMock.mockReturnValueOnce([
      {
        _id: "check-1",
        checkRunId: "swarm_judge:session-1:sched:too-many",
        status: "failed",
        checkType: "goal_completion",
        swarmPartialFindings: {
          outcome: "partial",
          findings: [],
          reasonCodes: ["too_many_criteria"],
        },
      },
    ]);
    render(
      <SwarmJudgeSection
        threadId="session-1"
        goalScore={{
          status: "failed",
          generationId: "sched:too-many",
          error:
            "The judge did not return a valid measurement (too_many_criteria). This goal has too many parts to grade. Shorten or split it into separate goals.",
        }}
      />,
    );
    expect(
      screen.getByText(
        "This goal has too many parts to grade. Shorten or split it into separate goals.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Run the judge again/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /retry/i }),
    ).not.toBeInTheDocument();
  });
});
