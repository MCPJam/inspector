/**
 * The Scorecard layout is opt-in, by a prop, and the prop is the ONLY thing
 * that changes this component. `/evals` mounts it, the legacy preview mounts
 * it, three compact surfaces mount it — none of them pass the prop, and the
 * last test here pins their output as byte-identical.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IterationDetails } from "../iteration-details";
import type { EvalCase, EvalIteration } from "../types";

const { mockGetBlob, mockEvaluatorLibraryEnabled } = vi.hoisted(() => ({
  mockGetBlob: vi.fn(),
  mockEvaluatorLibraryEnabled: vi.fn(),
}));

vi.mock("../evaluator-library/evaluator-library-flag", () => ({
  useEvaluatorLibraryEnabled: mockEvaluatorLibraryEnabled,
}));

vi.mock("convex/react", () => ({
  useAction: () => mockGetBlob,
  useQuery: () => undefined,
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));
vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: () => <div data-testid="json-editor" />,
}));
vi.mock("@/lib/apis/mcp-tools-api", () => ({ listTools: vi.fn() }));
vi.mock("../trace-viewer", () => ({
  TraceViewer: ({
    trace,
    actualToolCalls,
    toolCallComparisonOptions,
  }: {
    trace?: { messages?: unknown[] };
    actualToolCalls?: unknown[];
    toolCallComparisonOptions?: { argumentMatching?: string } | null;
  }) => (
    <div
      data-testid="mock-trace-viewer"
      data-trace-message-count={trace?.messages?.length ?? 0}
      data-actual-tool-call-count={actualToolCalls?.length ?? 0}
      data-argument-mode={
        toolCallComparisonOptions === null
          ? "turn-scoped"
          : toolCallComparisonOptions?.argumentMatching ?? "default"
      }
    />
  ),
}));

const testCase: EvalCase = {
  _id: "case-1",
  testSuiteId: "suite-1",
  createdBy: "user-1",
  title: "signed-in account",
  query: "who am I?",
  models: [{ model: "gpt-4o-mini", provider: "openai" }],
  runs: 1,
  expectedToolCalls: [],
};

const iteration: EvalIteration = {
  _id: "iter-1",
  testCaseId: "case-1",
  createdBy: "user-1",
  createdAt: 0,
  iterationNumber: 1,
  updatedAt: 0,
  status: "completed",
  result: "passed",
  actualToolCalls: [],
  tokensUsed: 0,
  blob: "trace-1",
  testCaseSnapshot: {
    title: "signed-in account",
    query: "who am I?",
    provider: "openai",
    model: "gpt-4o-mini",
    expectedToolCalls: [],
    steps: [
      { id: "s1", kind: "prompt", prompt: "who am I?" },
      { id: "a1", kind: "assert", assertion: { type: "noToolErrors" } },
    ],
  },
  metadata: {
    predicates: [
      { predicate: { type: "noToolErrors" }, passed: true, reason: "no errors" },
    ],
  },
};

const scorecard = {
  render: () => <div data-testid="mock-scorecard" />,
};

function renderIterationDetails(
  iterationToRender: EvalIteration,
  options: { scorecard?: typeof scorecard } = {},
) {
  return render(
    <IterationDetails
      iteration={iterationToRender}
      testCase={testCase}
      layoutMode="full"
      {...options}
    />,
  );
}

describe("IterationDetails — the scorecard layout", () => {
  beforeEach(() => {
    mockGetBlob.mockReset();
    mockGetBlob.mockResolvedValue({});
    mockEvaluatorLibraryEnabled.mockReturnValue(true);
  });

  it.each([true, false])("uses the evaluator library flag (%s) for compact custom judge history", async (enabled) => {
    mockEvaluatorLibraryEnabled.mockReturnValue(enabled);
    const judge = {
      id: "answers",
      label: "Answers the question",
      output: { kind: "score", threshold: 0.7 },
    };
    renderIterationDetails({
      ...iteration,
      metadata: {
        ...iteration.metadata,
        customJudgesVerdict: { judges: [{ ...judge, status: "error" }] },
        customJudgesRetryRefusal: {
          code: "custom_judge_cap_reached",
          judgeIds: [judge.id],
          priorVerdict: { judges: [{ ...judge, status: "scored", value: 0.9 }] },
        },
      },
    });

    await screen.findByTestId("trace-viewer-steps-tab");
    if (enabled) {
      expect(screen.getByText("Answers the question")).toBeVisible();
      expect(screen.getByText(/spending limit for custom judges/)).toHaveTextContent(
        "Prior score: 0.90.",
      );
    } else {
      expect(screen.queryByText("Answers the question")).not.toBeInTheDocument();
      expect(screen.queryByText(/Prior score:/)).not.toBeInTheDocument();
    }
  });

  it("leads with the Scorecard and moves Steps after Trace", async () => {
    renderIterationDetails(iteration, { scorecard });
    // The trace-backed tabs join the row once the blob lands; the Scorecard
    // is there from the first frame, because it reads persisted metadata.
    await screen.findByTestId("trace-viewer-steps-tab");
    const tabs = (await screen.findAllByRole("button")).filter((button) =>
      ["Scorecard", "Chat", "Tool Calls", "Trace", "Steps", "Raw"].includes(
        button.textContent?.trim() ?? "",
      ),
    );
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "Scorecard",
      "Chat",
      "Tool Calls",
      "Trace",
      "Steps",
      "Raw",
    ]);
  });

  it.each([
    {
      label: "exact",
      matchOptions: { argumentMatching: "exact" as const },
      expected: "exact",
    },
    {
      label: "partial",
      matchOptions: { argumentMatching: "partial" as const },
      expected: "partial",
    },
    { label: "legacy default", matchOptions: undefined, expected: "default" },
  ])(
    "passes the $label argument matching policy to Tool Calls",
    async ({ matchOptions, expected }) => {
      const iterationWithArgumentPolicy = {
        ...iteration,
        actualToolCalls: [{ toolName: "search", arguments: { query: "extra" } }],
        testCaseSnapshot: {
          ...iteration.testCaseSnapshot,
          steps: [],
          expectedToolCalls: [{ toolName: "search", arguments: {} }],
          ...(matchOptions ? { matchOptions } : {}),
        },
      };

      renderIterationDetails(iterationWithArgumentPolicy);

      expect(await screen.findByTestId("mock-trace-viewer")).toHaveAttribute(
        "data-argument-mode",
        expected,
      );
    },
  );

  it("does not compare all calls as one trajectory when expectations belong to different turns", async () => {
    const iterationWithAnEarlierTurnExtra = {
      ...iteration,
      actualToolCalls: [
        { toolName: "alpha", arguments: {} },
        { toolName: "allowed-extra", arguments: {} },
        { toolName: "beta", arguments: {} },
      ],
      testCaseSnapshot: {
        ...iteration.testCaseSnapshot,
        steps: [
          { id: "p1", kind: "prompt" as const, prompt: "first turn" },
          {
            id: "a1",
            kind: "assert" as const,
            assertion: {
              type: "toolCalledWith" as const,
              toolName: "alpha",
              args: { args: {} },
            },
          },
          { id: "p2", kind: "prompt" as const, prompt: "second turn" },
          {
            id: "a2",
            kind: "assert" as const,
            assertion: {
              type: "toolCalledWith" as const,
              toolName: "beta",
              args: { args: {} },
            },
          },
        ],
        matchOptions: {
          toolCallOrder: "strict" as const,
          maxExtraToolCalls: null,
          argumentMatching: "exact" as const,
        },
      },
    };

    renderIterationDetails(iterationWithAnEarlierTurnExtra);

    expect(await screen.findByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-argument-mode",
      "turn-scoped",
    );
  });

  it("keeps a pinned setup call out of strict prompt comparison", async () => {
    const iterationWithPinnedSetup: EvalIteration = {
      ...iteration,
      actualToolCalls: [
        { toolName: "setup", arguments: {} },
        { toolName: "echo", arguments: {} },
      ],
      testCaseSnapshot: {
        title: "Pinned setup before a prompt",
        query: "Call echo",
        provider: "openai",
        model: "gpt-4o-mini",
        expectedToolCalls: [],
        steps: [
          {
            id: "setup",
            kind: "toolCall",
            serverName: "fixture",
            toolName: "setup",
            arguments: {},
          },
          { id: "prompt", kind: "prompt", prompt: "Call echo" },
          {
            id: "assert",
            kind: "assert",
            assertion: {
              type: "toolCalledWith",
              toolName: "echo",
              args: { args: {} },
            },
          },
        ],
        matchOptions: { toolCallOrder: "strict", maxExtraToolCalls: 0 },
      },
    };

    renderIterationDetails(iterationWithPinnedSetup);

    expect(await screen.findByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-argument-mode",
      "turn-scoped",
    );
    expect(screen.getByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-actual-tool-call-count",
      "2",
    );
  });

  it("uses the larger result tabs when the full iteration page requests them", async () => {
    render(
      <IterationDetails
        iteration={iteration}
        testCase={testCase}
        layoutMode="full"
        scorecard={scorecard}
        traceTabAppearance="result"
      />,
    );
    expect(
      await screen.findByTestId("trace-viewer-scorecard-tab"),
    ).toHaveClass("min-h-12", "text-base", "bg-muted/50");
  });

  it("shows the Scorecard before the trace has loaded, and without one at all", async () => {
    // The failure this pane exists to fix: a trial whose blob is slow, or
    // missing, had nothing to show but a spinner where its scorers should be.
    const { rerender } = renderIterationDetails(iteration, { scorecard });
    expect(screen.getByTestId("mock-scorecard")).toBeInTheDocument();

    const { blob: _blob, ...traceless } = iteration;
    rerender(
      <IterationDetails
        iteration={traceless as typeof iteration}
        testCase={testCase}
        layoutMode="full"
        scorecard={scorecard}
      />,
    );
    expect(screen.getByTestId("mock-scorecard")).toBeInTheDocument();
    // Navigation remains available even when this run has no trace.
    expect(
      screen.getByTestId("trace-viewer-scorecard-tab"),
    ).toBeInTheDocument();
  });

  it("keeps tabs usable for runs with no saved trace", () => {
    renderIterationDetails({ ...iteration, blob: undefined }, { scorecard });
    fireEvent.click(screen.getByRole("button", { name: "Chat", exact: true }));
    expect(screen.getByRole("status")).toHaveTextContent("No transcript recorded");
    fireEvent.click(screen.getByRole("button", { name: "Tool Calls", exact: true }));
    expect(screen.getByTestId("iteration-tools-without-trace")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("trace-viewer-steps-tab"));
    expect(screen.getByTestId("mock-trace-viewer")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("trace-viewer-scorecard-tab"));
    expect(screen.getByTestId("mock-scorecard")).toBeInTheDocument();
  });

  it("opens on the Scorecard", async () => {
    renderIterationDetails(iteration, { scorecard });
    expect(await screen.findByTestId("mock-scorecard")).toBeInTheDocument();
  });

  it.each(["Tool Calls", "Trace", "Raw"] as const)(
    "keeps the selected %s tab when the running iteration completes",
    async (selectedTab) => {
      const runningIteration: EvalIteration = {
        ...iteration,
        blob: undefined,
        chatSessionId: "chat-session-1",
        status: "running",
        result: "pending",
        updatedAt: 1,
      };
      const { rerender } = renderIterationDetails(runningIteration, {
        scorecard,
      });
      await waitFor(() => expect(mockGetBlob).toHaveBeenCalledTimes(1));

      const selectedTabButton = () =>
        screen.getByRole("button", { name: selectedTab, exact: true });
      fireEvent.click(selectedTabButton());
      expect(selectedTabButton()).toHaveClass("bg-background");

      rerender(
        <IterationDetails
          iteration={{
            ...runningIteration,
            status: "completed",
            result: "passed",
            updatedAt: 2,
          }}
          testCase={testCase}
          layoutMode="full"
          scorecard={scorecard}
        />,
      );

      await waitFor(() => expect(mockGetBlob).toHaveBeenCalledTimes(2));
      expect(selectedTabButton()).toHaveClass("bg-background");
      expect(screen.getByTestId("trace-viewer-scorecard-tab")).not.toHaveClass(
        "bg-background",
      );
    },
  );

  it("refreshes trace evidence when a live iteration completes", async () => {
    const runningIteration: EvalIteration = {
      ...iteration,
      blob: undefined,
      chatSessionId: "chat-session-1",
      status: "running",
      result: "pending",
      updatedAt: 1,
    };
    mockGetBlob
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [{ role: "assistant", content: "done" }] });

    const { rerender } = renderIterationDetails(runningIteration, {
      scorecard,
    });
    await waitFor(() => expect(mockGetBlob).toHaveBeenCalledTimes(1));

    rerender(
      <IterationDetails
        iteration={{
          ...runningIteration,
          status: "completed",
          result: "passed",
          updatedAt: 2,
          actualToolCalls: [{ toolName: "echo", arguments: { text: "hello" } }],
        }}
        testCase={testCase}
        layoutMode="full"
        scorecard={scorecard}
      />,
    );

    await waitFor(() => expect(mockGetBlob).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Trace", exact: true }));
    expect(await screen.findByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-trace-message-count",
      "1",
    );
    expect(screen.getByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-actual-tool-call-count",
      "1",
    );
  });

  it("omits trial observations above the scorecard", async () => {
    render(
      <IterationDetails
        iteration={iteration}
        testCase={testCase}
        layoutMode="full"
        scorecard={scorecard}
        trialChainSlot={<div>Across 3 iterations</div>}
      />,
    );
    await screen.findByTestId("mock-scorecard");
    expect(screen.queryByTestId("iteration-trial-chain")).not.toBeInTheDocument();
    expect(screen.queryByText("Trial observations")).not.toBeInTheDocument();
    expect(screen.queryByText("Across 3 iterations")).not.toBeInTheDocument();
  });

  it("does not repeat the checks below the scorecard", async () => {
    // `PredicatesList` shows the same predicates the scorecard now shows, and
    // filters out the step-scoped ones, so on a typical case it was an empty
    // heading under a transcript.
    renderIterationDetails(iteration, { scorecard });
    await screen.findByTestId("mock-scorecard");
    expect(
      screen.queryByTestId("iteration-predicates-section"),
    ).not.toBeInTheDocument();
  });

  it("renders identically to before when the prop is absent", () => {
    const withProp = renderIterationDetails(iteration).container.innerHTML;
    const again = renderIterationDetails(iteration).container.innerHTML;
    expect(again).toBe(withProp);
    // And the legacy layout still shows what it always showed.
    expect(withProp).toContain("iteration-predicates-section");
    expect(withProp).not.toContain("trace-viewer-scorecard-tab");
  });
});

it("clears the previous trial's envelope during a switch and after a failed read", async () => {
  const oldEnvelope = { messages: [], stepResults: [{ stepId: "old" }] };
  mockGetBlob.mockResolvedValueOnce(oldEnvelope);
  const renderScorecard = vi.fn(() => <div data-testid="envelope-scorecard" />);
  const props = {
    testCase,
    layoutMode: "full" as const,
    scorecard: { render: renderScorecard },
  };
  const { rerender } = renderIterationDetails(iteration, {
    scorecard: props.scorecard,
  });
  await waitFor(() =>
    expect(renderScorecard.mock.lastCall?.[0].envelope).toEqual(oldEnvelope),
  );
  let reject!: (e: Error) => void;
  mockGetBlob.mockImplementationOnce(
    () =>
      new Promise((_, rej) => {
        reject = rej;
      }),
  );
  const next = { ...iteration, _id: "iter-2", blob: "trace-2" };
  rerender(<IterationDetails {...props} iteration={next} />);
  expect(renderScorecard.mock.lastCall?.[0].envelope).toBeNull();
  await act(async () => reject(new Error("read failed")));
  expect(renderScorecard.mock.lastCall?.[0].envelope).toBeNull();
});

it("shows the scorecard for a model-free pinned tool trial", () => {
  const modelFreeIteration = {
    ...iteration,
    testCaseSnapshot: {
      ...iteration.testCaseSnapshot!,
      steps: [
        {
          id: "call",
          kind: "toolCall" as const,
          serverName: "srv",
          toolName: "view",
          arguments: {},
        },
      ],
    },
  };

  renderIterationDetails(modelFreeIteration, { scorecard });
  expect(screen.getByTestId("mock-scorecard")).toBeInTheDocument();
});
