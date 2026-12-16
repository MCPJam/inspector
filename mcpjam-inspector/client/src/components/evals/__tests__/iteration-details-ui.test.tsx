import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IterationDetails } from "../iteration-details";
import type { EvalCase, EvalIteration } from "../types";

const { mockGetBlob, mockJsonEditor, mockCopy } = vi.hoisted(() => ({
  mockCopy: vi.fn().mockResolvedValue(true),
  mockGetBlob: vi.fn(),
  mockJsonEditor: vi.fn((props: any) => (
    <div data-testid="json-editor">{JSON.stringify(props.value)}</div>
  )),
}));

vi.mock("@/lib/clipboard", () => ({ copyToClipboard: (...args: unknown[]) => mockCopy(...args) }));

const expectedToolCalls = [
  {
    toolName: "read_me",
    arguments: {},
  },
];

const actualToolCalls = [
  {
    toolName: "read_me",
    arguments: {},
  },
];

vi.mock("convex/react", () => ({
  useAction: () => mockGetBlob,
  useQuery: () => undefined,
  useQueries: () => ({}),
  // No Convex identity: nothing to wait on, so `useActorCanQuery` lets the
  // suite-config read through exactly as it did before it was gated.
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: (props: any) => mockJsonEditor(props),
}));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: vi.fn(),
}));

vi.mock("../trial-judge-review", () => ({
  TrialJudgeReviewPanel: (props: { iterationId: string }) => (
    <div
      data-testid="mock-trial-judge-review"
      data-iteration={props.iterationId}
    />
  ),
}));

vi.mock("../trace-viewer", () => ({
  TraceViewer: (props: {
    hostSnapshot?: { hostStyle: string } | null;
    chromeDensity?: string;
    fillContent?: boolean;
    frame?: string;
    expectedToolCalls?: unknown[];
    actualToolCalls?: unknown[];
  }) => (
    <div
      data-testid="mock-trace-viewer"
      data-host-style={props.hostSnapshot?.hostStyle}
      data-chrome-density={props.chromeDensity ?? "default"}
      data-fill-content={String(props.fillContent ?? false)}
      data-frame={props.frame}
      data-expected-tool-count={String(props.expectedToolCalls?.length ?? 0)}
      data-actual-tool-count={String(props.actualToolCalls?.length ?? 0)}
    />
  ),
}));

const testCase: EvalCase = {
  _id: "case-1",
  testSuiteId: "suite-1",
  createdBy: "user-1",
  title: "eval-read-me",
  query: "read me",
  models: [{ model: "gpt-4o-mini", provider: "openai" }],
  runs: 1,
  expectedToolCalls,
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
  actualToolCalls,
  tokensUsed: 0,
};

describe("IterationDetails raw tool calls", () => {
  beforeEach(() => {
    mockGetBlob.mockReset();
    mockJsonEditor.mockClear();
  });

  it("renders stringified JSON arguments with the shared viewer in formatted mode", () => {
    const formattedTestCase: EvalCase = {
      ...testCase,
      expectedToolCalls: [],
    };
    const formattedIteration: EvalIteration = {
      ...iteration,
      actualToolCalls: [
        {
          toolName: "create_view",
          arguments: {
            elements: '[{"type":"rectangle","id":"r1"}]',
          },
        },
      ],
    };

    render(
      <IterationDetails
        iteration={formattedIteration}
        testCase={formattedTestCase}
      />,
    );

    expect(screen.getAllByTestId("json-editor")).toHaveLength(1);
    expect(mockJsonEditor.mock.calls.map(([props]) => props)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: [{ type: "rectangle", id: "r1" }],
          viewOnly: true,
          collapsible: true,
          defaultExpandDepth: 1,
          collapseStringsAfterLength: 160,
          expandJsonStrings: true,
        }),
      ]),
    );
  });

  it("renders expected and actual tool calls with the shared JSON viewer", () => {
    render(<IterationDetails iteration={iteration} testCase={testCase} />);

    fireEvent.click(screen.getByRole("button", { name: /raw/i }));

    expect(screen.getAllByTestId("json-editor")).toHaveLength(2);

    const jsonEditorProps = mockJsonEditor.mock.calls.map(([props]) => props);

    expect(jsonEditorProps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: expectedToolCalls,
          viewOnly: true,
          collapsible: true,
          defaultExpandDepth: 2,
          collapseStringsAfterLength: 160,
        }),
        expect.objectContaining({
          value: actualToolCalls,
          viewOnly: true,
          collapsible: true,
          defaultExpandDepth: 2,
          collapseStringsAfterLength: 160,
        }),
      ]),
    );
  });
});

describe("IterationDetails full layout (trace-first)", () => {
  beforeEach(() => {
    mockGetBlob.mockReset();
    mockJsonEditor.mockClear();
    mockGetBlob.mockResolvedValue({
      messages: [{ role: "user", content: "hello" }],
    });
  });

  it("shows tool renames from a saved trial without changing the graded calls", async () => {
    mockGetBlob.mockResolvedValueOnce({
      messages: [{ role: "user", content: "hello" }],
      spans: [{
        id: "model", category: "llm", name: "LLM", startMs: 0, endMs: 1,
        toolRenames: [{ originalName: "cart.add", modelName: "cart_add" }],
      }],
    });
    render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, blob: "saved-trace" }}
        testCase={testCase}
      />,
    );
    expect(await screen.findByText("cart.add")).toBeInTheDocument();
    expect(screen.getByText("cart_add")).toBeInTheDocument();
    expect(screen.getByTestId("mock-trace-viewer")).toHaveAttribute("data-actual-tool-count", "1");
  });

  it("places trace first when layout is full and a blob exists (tool compare lives in TraceViewer)", async () => {
    const { container } = render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, blob: "blob-1" }}
        testCase={testCase}
      />,
    );

    const viewer = await screen.findByTestId("mock-trace-viewer");

    expect(viewer).toHaveAttribute("data-chrome-density", "compact");
    expect(viewer).toHaveAttribute("data-fill-content", "true");
    expect(viewer).toHaveAttribute("data-frame", "none");
    expect(viewer).toHaveAttribute("data-expected-tool-count", "1");
    expect(viewer).toHaveAttribute("data-actual-tool-count", "1");

    expect(
      container.querySelector('[data-testid="iteration-tool-calls-section"]'),
    ).toBeNull();

    const ordered = container.querySelectorAll(
      '[data-testid="iteration-trace-section"], [data-testid="iteration-tool-calls-section"]',
    );
    expect(ordered).toHaveLength(1);
    expect(ordered[0]).toHaveAttribute(
      "data-testid",
      "iteration-trace-section",
    );
  });

  it("does not duplicate tool calls below trace in compact layout when a blob exists", async () => {
    const { container } = render(
      <IterationDetails
        iteration={{ ...iteration, blob: "blob-1" }}
        testCase={testCase}
      />,
    );

    const viewer = await screen.findByTestId("mock-trace-viewer");

    expect(viewer).toHaveAttribute("data-chrome-density", "default");
    expect(viewer).toHaveAttribute("data-expected-tool-count", "1");
    expect(viewer).toHaveAttribute("data-actual-tool-count", "1");

    expect(
      container.querySelector('[data-testid="iteration-tool-calls-section"]'),
    ).toBeNull();
  });
});

describe("IterationDetails trace blob load error", () => {
  const convexConnectionLostMessage =
    "[CONVEX A(testSuites:getTestIterationBlob)] Connection lost while action was in flight Called by client";

  beforeEach(() => {
    mockGetBlob.mockReset();
    mockJsonEditor.mockClear();
  });

  it("shows a friendly trace load error, technical details, and retries the blob action", async () => {
    mockGetBlob
      .mockRejectedValueOnce(new Error(convexConnectionLostMessage))
      .mockResolvedValueOnce({ messages: [{ role: "user", content: "hi" }] });

    render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, blob: "blob-conn" }}
        testCase={testCase}
      />,
    );

    const panel = await screen.findByTestId("iteration-trace-load-error");
    expect(panel).toBeInTheDocument();
    expect(screen.getByText("Connection interrupted")).toBeInTheDocument();
    expect(
      screen.getByText(
        /We lost contact with the server while loading this trace/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(convexConnectionLostMessage),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /technical details/i }));
    expect(
      await screen.findByText(convexConnectionLostMessage),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    await waitFor(() => expect(mockGetBlob).toHaveBeenCalledTimes(2));
    expect(mockGetBlob).toHaveBeenLastCalledWith({ iterationId: "iter-1" });
    await screen.findByTestId("mock-trace-viewer");
  });

  it("shows generic copy for unknown blob load errors", async () => {
    mockGetBlob.mockRejectedValueOnce(new Error("Something weird happened"));

    render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, blob: "blob-x" }}
        testCase={testCase}
      />,
    );

    expect(await screen.findByText("Couldn't load trace")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Something went wrong while loading the recorded trace/i,
      ),
    ).toBeInTheDocument();
  });
});

describe("IterationDetails judge review gate", () => {
  const judgeCase = {
    caseKey: "case-1",
    gradingKey: "case-1#1",
    iterationId: "iter-1",
    score: 0.42,
    passed: false,
    reason: "The answer never named the file.",
    rubricHits: [],
  };

  beforeEach(() => {
    mockGetBlob.mockReset();
    mockJsonEditor.mockClear();
  });

  it("offers the calibration label for a trial from a suite run", () => {
    render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, suiteRunId: "run-1" }}
        testCase={testCase}
        judgeCase={judgeCase}
        enableJudgeReview
      />,
    );
    expect(screen.getByTestId("mock-trial-judge-review")).toHaveAttribute(
      "data-iteration",
      "iter-1",
    );
  });

  it("shows only the read-only verdict for a quick-run trial", () => {
    // No `suiteRunId`: the backend refuses every label for this trial
    // (`JUDGE_REVIEW_NO_RUN`), so the control is not offered at all.
    render(
      <IterationDetails
        layoutMode="full"
        iteration={iteration}
        testCase={testCase}
        judgeCase={judgeCase}
        enableJudgeReview
      />,
    );
    expect(screen.queryByTestId("mock-trial-judge-review")).toBeNull();
    expect(
      screen.getByText(/The answer never named the file/),
    ).toBeInTheDocument();
  });

  it("shows the verdict up front for a suite-run trial when review is off", () => {
    // The case page leaves review off: the judge is never hidden behind a
    // reveal, and no label control is offered.
    render(
      <IterationDetails
        layoutMode="full"
        iteration={{ ...iteration, suiteRunId: "run-1" }}
        testCase={testCase}
        judgeCase={judgeCase}
      />,
    );
    expect(screen.queryByTestId("mock-trial-judge-review")).toBeNull();
    expect(
      screen.getByText(/The answer never named the file/),
    ).toBeInTheDocument();
  });
});

describe("IterationDetails host presentation", () => {
  beforeEach(() => {
    mockGetBlob.mockResolvedValue({
      messages: [{ role: "user", content: "hello" }],
    });
  });

  it("passes the run host snapshot to the viewer", async () => {
    render(
      <IterationDetails
        iteration={{ ...iteration, blob: "host-trace" }}
        testCase={testCase}
        layoutMode="full"
        hostSnapshot={{ hostStyle: "chatgpt" }}
      />,
    );
    expect(await screen.findByTestId("mock-trace-viewer")).toHaveAttribute(
      "data-host-style",
      "chatgpt",
    );
  });

  it("does not substitute generic chat for an unavailable required run config", async () => {
    render(
      <IterationDetails
        iteration={{ ...iteration, blob: "host-trace" }}
        testCase={testCase}
        layoutMode="full"
        hostSnapshot={null}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load this run's host configuration.",
    );
    expect(screen.queryByTestId("mock-trace-viewer")).not.toBeInTheDocument();
  });
});

it("shows a timeout summary and retains worker diagnostics in the disclosure", async () => {
  render(<IterationDetails iteration={{ ...iteration, status: "timed_out", result: "timed_out",
    error: "Worker heartbeat lost.", errorDetails: '{"worker":"stopped"}' }} testCase={testCase} />);
  expect(screen.getByText("Run timed out")).toBeInTheDocument();
  expect(screen.queryByText(/Worker heartbeat lost/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByText(/Worker heartbeat lost/)).toHaveTextContent('"worker": "stopped"');
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await waitFor(() => expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining("Worker heartbeat lost.")));
});
