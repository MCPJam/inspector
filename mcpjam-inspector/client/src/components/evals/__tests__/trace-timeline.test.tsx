import type { ReactNode } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen, fireEvent, within } from "@testing-library/react";
import type {
  EvalTraceBrowserInteractionStepView,
  EvalTraceSpan,
} from "@/shared/eval-trace";
import { selectAxisTickPercents, TraceTimeline } from "../trace-timeline";
import {
  describeMockCall,
  MOCK_ANSWER_SPAN_PREFIX,
  type MockCallMark,
} from "@/shared/mock-answer-span";

const mockCapture = vi.fn();

vi.mock("@/lib/analytics", () => ({
  track: (event: string, props: unknown) => mockCapture(event, props),
}));

/** Label button for a trace row (avoids colliding with expand chevron buttons on LLM rows). */
function getTraceRowLabelButtonContaining(text: string) {
  const row = screen.getAllByTestId("trace-row").find((el) =>
    el.textContent?.includes(text),
  );
  expect(row).toBeTruthy();
  return within(row!).getByTestId("trace-row-label-button");
}

vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => (
    <div data-testid="resizable-panel-group">{children}</div>
  ),
  ResizablePanel: ({
    children,
    className,
    defaultSize,
    minSize,
    maxSize,
  }: {
    children: ReactNode;
    className?: string;
    defaultSize?: number;
    minSize?: number;
    maxSize?: number;
  }) => (
    <div
      data-testid="resizable-panel"
      data-default-size={defaultSize}
      data-min-size={minSize}
      data-max-size={maxSize}
      className={className}
    >
      {children}
    </div>
  ),
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: { value: unknown }) => (
    <div data-testid="json-editor">{JSON.stringify(value)}</div>
  ),
  ScrollableJsonView: ({ value }: { value: unknown }) => (
    <div data-testid="json-editor">{JSON.stringify(value)}</div>
  ),
}));

beforeEach(() => {
  mockCapture.mockClear();
});

describe("harness span metadata", () => {
  const llmSpans = (finishReason?: string): EvalTraceSpan[] => [
    { id: "step-0", name: "Step 1", category: "step", startMs: 0, endMs: 1000, stepIndex: 0 },
    {
      id: "step-0-llm",
      parentId: "step-0",
      name: "LLM",
      category: "llm",
      startMs: 0,
      endMs: 1000,
      stepIndex: 0,
      modelId: "claude-opus-4-8",
      provider: "anthropic",
      outputTokens: 200,
      responseId: "msg_abc",
      ttfcMs: 240,
      ...(finishReason ? { finishReason } : {}),
    },
  ];

  it("shows provider, finish reason, TTFC, and throughput in the detail pane (llm row)", () => {
    render(<TraceTimeline recordedSpans={llmSpans("length")} transcriptMessages={[]} />);
    // Step rows are hidden; the llm row is the last label button.
    const labelButtons = screen.getAllByTestId("trace-row-label-button");
    fireEvent.click(labelButtons[labelButtons.length - 1]);
    const meta = screen.getByTestId("trace-span-metadata");
    expect(meta.textContent).toContain("anthropic");
    // finish reason surfaces as plain text (no special badge).
    expect(meta.textContent).toContain("length");
    expect(meta.textContent).toContain("TTFC");
    // 200 output tokens / 1.0s = 200.0 tok/s
    expect(meta.textContent).toContain("200.0 tok/s");
  });

  // Rehydrated sessions rebuild the transcript from the UI, so it can be
  // shorter than the server transcript the span indices were recorded against.
  it("renders when span message indices point past the transcript", () => {
    const staleSpans: EvalTraceSpan[] = [
      {
        id: "step-0",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 500,
        stepIndex: 0,
        promptIndex: 0,
        messageStartIndex: 5,
        messageEndIndex: 6,
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={staleSpans}
        transcriptMessages={[
          { role: "user", content: "what's the weather" },
          { role: "assistant", content: "it's sunny" },
        ]}
      />,
    );
    const rows = screen.getAllByTestId("trace-row");
    expect(rows.length).toBeGreaterThan(0);
    // Out-of-range indices must not borrow an unrelated user message as the
    // row's prompt label.
    expect(rows.some((row) => row.textContent?.includes("User:"))).toBe(false);
    expect(
      rows.some((row) => row.textContent?.includes("what's the weather")),
    ).toBe(false);
  });

  // A transcript whose last message is a user message would otherwise be the
  // one a backward walk lands on, mislabelling the row with an unrelated turn.
  it("borrows no user label when the transcript ends with a user message", () => {
    const staleSpans: EvalTraceSpan[] = [
      {
        id: "step-0",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 500,
        stepIndex: 0,
        promptIndex: 0,
        messageStartIndex: 5,
        messageEndIndex: 6,
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={staleSpans}
        transcriptMessages={[
          { role: "user", content: "what's the weather" },
          { role: "user", content: "still there?" },
        ]}
      />,
    );
    const rows = screen.getAllByTestId("trace-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.textContent?.includes("User:"))).toBe(false);
    expect(
      rows.some((row) => row.textContent?.includes("still there?")),
    ).toBe(false);
  });

  it("omits throughput on non-llm rows", () => {
    const spans: EvalTraceSpan[] = [
      { id: "step-0", name: "Step 1", category: "step", startMs: 0, endMs: 500, stepIndex: 0 },
      {
        id: "tool-0",
        parentId: "step-0",
        name: "read_me",
        category: "tool",
        startMs: 100,
        endMs: 300,
        stepIndex: 0,
        toolCallId: "c1",
        toolName: "read_me",
      },
    ];
    render(<TraceTimeline recordedSpans={spans} transcriptMessages={[]} />);
    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    fireEvent.click(within(toolRow!).getByTestId("trace-row-label-button"));
    expect(screen.queryByText(/tok\/s/)).toBeNull();
  });

  it("shows the JSON-RPC error code on a failed tool span", () => {
    const spans: EvalTraceSpan[] = [
      { id: "step-0", name: "Step 1", category: "step", startMs: 0, endMs: 500, stepIndex: 0 },
      {
        id: "tool-0",
        parentId: "step-0",
        name: "create_view",
        category: "tool",
        startMs: 100,
        endMs: 300,
        stepIndex: 0,
        status: "error",
        toolCallId: "c1",
        toolName: "create_view",
        mcpErrorCode: -32602,
      },
    ];
    render(<TraceTimeline recordedSpans={spans} transcriptMessages={[]} />);
    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("create_view"));
    fireEvent.click(within(toolRow!).getByTestId("trace-row-label-button"));
    const codeEl = screen.getByTestId("trace-mcp-error-code");
    // Neutral "MCP error" label + standard code name (not "JSON-RPC … server").
    expect(codeEl.textContent).toContain("-32602");
    expect(codeEl.textContent).toContain("Invalid params");
    expect(codeEl.textContent).not.toContain("JSON-RPC error code");
  });

  describe("a tool call a mock handled", () => {
    const sources: Array<[string, MockCallMark, string]> = [
      ["its saved answer", { mockId: "m1", version: 2, tool: "echo", source: "saved" }, "its saved answer"],
      ["a saved case", { mockId: "m1", version: 2, tool: "echo", source: "saved", caseIndex: 1 }, "its saved answer (case 2)"],
      [
        "a catch-all case",
        { mockId: "m1", version: 2, tool: "echo", source: "saved", caseIndex: 0, catchAll: true },
        "its catch-all answer (case 1, which matches any input)",
      ],
      ["its records", { mockId: "m1", version: 2, tool: "echo", source: "state" }, "its records"],
      [
        "a forward to the real tool",
        { mockId: "m1", version: 2, tool: "echo", source: "forwarded", realServerId: "real1", realTool: "say" },
        "forwarded to say on server real1",
      ],
      [
        "a blocked forward",
        { mockId: "m1", version: 2, tool: "echo", source: "blocked", realTool: "say", refusal: "blocked_by_policy" },
        "a forward to say was refused (blocked_by_policy)",
      ],
      ["no saved answer", { mockId: "m1", version: 2, tool: "echo", source: "unmatched" }, "no saved answer matched"],
    ];

    const spansWith = (mark?: MockCallMark): EvalTraceSpan[] => [
      { id: "step-0", name: "Step 1", category: "step", startMs: 0, endMs: 500, stepIndex: 0 },
      { id: "tool-a", parentId: "step-0", name: "echo", category: "tool", startMs: 100, endMs: 300, stepIndex: 0, toolCallId: "a", toolName: "echo", toolOrigin: "mcp" },
      ...(mark
        ? [{ id: "mock-a", parentId: "tool-a", name: `${MOCK_ANSWER_SPAN_PREFIX}${describeMockCall(mark)}`, category: "step" as const, startMs: 100, endMs: 300, stepIndex: 0 }]
        : []),
    ];

    const openEcho = () =>
      fireEvent.click(
        within(
          screen.getAllByTestId("trace-row").find((el) => el.textContent?.includes("echo"))!,
        ).getByTestId("trace-row-label-button"),
      );

    it.each(sources)("says who answered: %s", (_name, mark, phrase) => {
      render(<TraceTimeline recordedSpans={spansWith(mark)} transcriptMessages={[]} />);
      openEcho();
      expect(screen.getByTestId("trace-span-metadata").textContent).toContain(
        `Answered by: the mock: ${phrase} (mock m1, version 2)`,
      );
    });

    it("says nothing on a call no mock handled", () => {
      render(<TraceTimeline recordedSpans={spansWith()} transcriptMessages={[]} />);
      openEcho();
      expect(screen.queryByTestId("trace-span-metadata")).toBeNull();
    });

    it("gives the call nothing to open, since its details already say who answered", () => {
      render(<TraceTimeline recordedSpans={spansWith(sources[0]![1])} transcriptMessages={[]} />);
      expect(screen.queryByRole("button", { name: /(Expand|Collapse) Tool · echo/ })).toBeNull();
    });
  });

  describe("a question a tool call asked", () => {
    const question = 'Question: "Archive the QA item named kestrel-7731 for good?" -> accept';
    // A hosted turn: the engine's step, plus the turn's own wrap of the same call,
    // whose step span the engine never records.
    const hostedSpans: EvalTraceSpan[] = [
      { id: "eval-backend-prompt-0-step-0", name: "Step 1", category: "step", promptIndex: 0, stepIndex: 0, startMs: 0, endMs: 900 },
      { id: "eval-backend-prompt-0-step-0-llm", parentId: "eval-backend-prompt-0-step-0", name: "LLM", category: "llm", promptIndex: 0, stepIndex: 0, startMs: 0, endMs: 400, inputTokens: 120, outputTokens: 30, totalTokens: 150 },
      { id: "tool-c1", parentId: "prompt-0-step-0", name: "archive_item", category: "tool", promptIndex: 0, stepIndex: 0, toolCallId: "c1", toolName: "archive_item", startMs: 400, endMs: 800 },
      { id: "ask-c1-0", parentId: "tool-c1", name: question, category: "step", promptIndex: 0, stepIndex: 0, messageStartIndex: 0, messageEndIndex: 1, status: "ok", startMs: 600, endMs: 600 },
    ];
    const transcript = [
      { role: "user" as const, content: "Archive kestrel-7731 please" },
      { role: "assistant" as const, content: "Archived it." },
    ];

    it("shows as an open row under the call, labelled with the question", () => {
      render(<TraceTimeline recordedSpans={hostedSpans} transcriptMessages={transcript} />);
      expect(screen.getByRole("button", { name: "Collapse Tool · archive_item" })).toBeTruthy();
      const rows = screen.getAllByTestId("trace-row").map((row) => row.textContent ?? "");
      const toolRow = rows.findIndex((text) => text.includes("Tool · archive_item"));
      const questionRow = rows.findIndex((text) => text.includes(question));
      expect(toolRow).toBeGreaterThanOrEqual(0);
      expect(questionRow).toBe(toolRow + 1);
    });

    it("details the question, not the model call of its step", () => {
      render(<TraceTimeline recordedSpans={hostedSpans} transcriptMessages={transcript} />);
      const row = screen.getAllByTestId("trace-row").find((el) => el.textContent?.includes(question))!;
      fireEvent.click(within(row).getByTestId("trace-row-label-button"));
      const detail = screen.getByTestId("trace-detail-pane");
      expect(detail.textContent).toContain(question);
      expect(detail.textContent).not.toContain("Archive kestrel-7731 please");
      expect(detail.textContent).not.toContain("Archived it.");
    });
  });

  describe("what the case's own steps did", () => {
    const action = (id: string, name: string, status: "ok" | "error" = "ok"): EvalTraceSpan => ({
      id, name, category: "step", authoredStepId: "agent-1", promptIndex: 0, startMs: 500, endMs: 900, status,
    });
    const spans: EvalTraceSpan[] = [
      { id: "step-0", name: "Step 1", category: "step", promptIndex: 0, stepIndex: 0, startMs: 0, endMs: 400 },
      { id: "step-0-llm", parentId: "step-0", name: "LLM", category: "llm", promptIndex: 0, stepIndex: 0, startMs: 0, endMs: 400 },
      action("a1", 'Agent step clicked button "Hold seat"'),
      action("a2", "Agent step gave up: the seat map is empty", "error"),
      action("a3", "Saved client approval denied"),
    ];
    const rowTexts = () => screen.getAllByTestId("trace-row").map((row) => row.textContent ?? "");
    const transcript = [{ role: "user" as const, content: "Hold seat 12A" }];

    it("shows each as its own row, and still no row for the model's step", () => {
      render(<TraceTimeline recordedSpans={spans} transcriptMessages={transcript} />);
      for (const { name } of spans.slice(2)) {
        expect(rowTexts().filter((text) => text.includes(name))).toHaveLength(1);
      }
      expect(rowTexts().some((text) => text.includes("Step 1"))).toBe(false);
    });

    it("keeps a failed one under the error filter", () => {
      render(<TraceTimeline recordedSpans={spans} transcriptMessages={transcript} timelineFilter="error" />);
      expect(rowTexts().some((text) => text.includes("Agent step gave up"))).toBe(true);
      expect(rowTexts().some((text) => text.includes("Agent step clicked"))).toBe(false);
    });

    it("details the action, not a model call", () => {
      render(<TraceTimeline recordedSpans={spans} transcriptMessages={transcript} />);
      fireEvent.click(getTraceRowLabelButtonContaining("Agent step clicked"));
      const detail = screen.getByTestId("trace-detail-pane");
      expect(detail.textContent).toContain('Agent step clicked button "Hold seat"');
      expect(detail.textContent).not.toContain("Hold seat 12A");
    });
  });

  it("omits the error-code line when no mcpErrorCode is present", () => {
    const spans: EvalTraceSpan[] = [
      { id: "step-0", name: "Step 1", category: "step", startMs: 0, endMs: 500, stepIndex: 0 },
      {
        id: "tool-0",
        parentId: "step-0",
        name: "read_me",
        category: "tool",
        startMs: 100,
        endMs: 300,
        stepIndex: 0,
        toolCallId: "c1",
        toolName: "read_me",
      },
    ];
    render(<TraceTimeline recordedSpans={spans} transcriptMessages={[]} />);
    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    fireEvent.click(within(toolRow!).getByTestId("trace-row-label-button"));
    expect(screen.queryByTestId("trace-mcp-error-code")).toBeNull();
  });
});

describe("selectAxisTickPercents", () => {
  it("uses only endpoints when unmeasured, zero, or very narrow", () => {
    expect(selectAxisTickPercents(-1)).toEqual([0, 100]);
    expect(selectAxisTickPercents(0)).toEqual([0, 100]);
    expect(selectAxisTickPercents(60)).toEqual([0, 100]);
  });

  it("adds a middle tick when there is moderate width", () => {
    expect(selectAxisTickPercents(180)).toEqual([0, 50, 100]);
  });

  it("omits the center tick but keeps quartiles when between moderate and full", () => {
    expect(selectAxisTickPercents(220)).toEqual([0, 25, 75, 100]);
  });

  it("shows all default ticks when the axis is wide enough", () => {
    expect(selectAxisTickPercents(300)).toEqual([0, 25, 50, 75, 100]);
  });
});

describe("TraceTimeline detail pane", () => {
  it("allows the detail pane to expand to full height", () => {
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 20,
        toolName: "read_me",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const [timelinePanel, detailPanel] =
      screen.getAllByTestId("resizable-panel");

    expect(timelinePanel).toHaveAttribute("data-default-size", "65");
    expect(timelinePanel).toHaveAttribute("data-min-size", "0");
    expect(detailPanel).toHaveAttribute("data-default-size", "35");
    expect(detailPanel).toHaveAttribute("data-min-size", "20");
    expect(detailPanel).not.toHaveAttribute("data-max-size");
  });

  it("shows tool input from transcript when span has toolName but no toolCallId", () => {
    const spans: EvalTraceSpan[] = [
      {
        id: "step-root",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 500,
        stepIndex: 0,
      },
      {
        id: "tool-a",
        parentId: "step-root",
        name: "read_me",
        category: "tool",
        startMs: 100,
        endMs: 220,
        stepIndex: 0,
        toolName: "read_me",
      },
    ];

    const transcriptMessages = [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-99",
            toolName: "read_me",
            input: { path: "README.md" },
          },
        ],
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();
    expect(
      within(toolRow!).getByTestId("trace-row-label-button"),
    ).not.toHaveTextContent(/120ms/);
    expect(
      screen
        .getAllByTestId("trace-row-duration-hit")
        .some((el) => el.textContent?.includes("120ms")),
    ).toBe(true);
    expect(toolRow!.textContent).not.toContain("README.md");
    fireEvent.click(within(toolRow!).getByTestId("trace-row-label-button"));

    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByTestId("json-editor").textContent).toContain(
      "README.md",
    );
    expect(
      within(pane).queryByRole("button", { name: "JSON" }),
    ).not.toBeInTheDocument();
    expect(
      within(pane).queryByRole("button", { name: "Plain" }),
    ).not.toBeInTheDocument();
  });

  it("selects a row from the outer row container", () => {
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 120,
        toolName: "read_me",
        toolCallId: "tc-100",
      },
    ];
    const transcriptMessages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-100",
            toolName: "read_me",
            input: { path: "README.md" },
          },
        ],
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();

    fireEvent.click(toolRow!);

    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByText("Tool · read_me")).toBeInTheDocument();
    expect(within(pane).getByTestId("json-editor").textContent).toContain(
      "README.md",
    );
  });

  it("hides step rows from the waterfall (only LLM/tool/error spans are shown)", () => {
    const spans = [
      {
        id: "p0-step0",
        name: "Step 1",
        category: "step" as const,
        startMs: 0,
        endMs: 120,
        promptIndex: 0,
        stepIndex: 0,
        messageStartIndex: 1,
        messageEndIndex: 3,
      },
    ];
    const transcriptMessages = [
      { role: "user", content: "Need docs" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-docs",
            toolName: "read_docs",
            input: { topic: "telemetry" },
          },
        ],
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    // Step rows are no longer rendered — only the prompt row should exist
    const allRows = screen.getAllByTestId("trace-row");
    const stepRow = allRows.find((el) => el.textContent?.includes("Step 1"));
    expect(stepRow).toBeUndefined();
  });

  it("marks tool spans as failed from transcript when persisted status is ok", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "step-root",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 500,
        stepIndex: 0,
      },
      {
        id: "tool-create-view",
        parentId: "step-root",
        name: "create_view",
        category: "tool",
        status: "ok",
        startMs: 100,
        endMs: 300,
        stepIndex: 0,
        toolCallId: "call-cv",
        toolName: "create_view",
      },
    ];

    const transcriptMessages = [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-cv",
            toolName: "create_view",
            input: { elements: [] },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-cv",
            toolName: "create_view",
            result: {
              isError: true,
              content: [{ type: "text", text: "Invalid JSON in elements" }],
            },
          },
        ],
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("create_view"));
    expect(toolRow).toBeTruthy();
    fireEvent.click(
      within(toolRow!).getByRole("button", { name: /Tool · create_view/i }),
    );

    const errorBar = screen.getByTestId("trace-row-bar-error");
    expect(errorBar.className).toContain("trace-waterfall-bar-error");

    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByLabelText("Error")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Filter timeline rows/ }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Error" }),
    );
    expect(
      screen
        .getAllByTestId("trace-row")
        .some((el) => el.textContent?.includes("create_view")),
    ).toBe(true);
  });

  it("does not render a reset button in the embedded toolbar", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "a",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 50,
      },
      {
        id: "b",
        parentId: "a",
        name: "t",
        category: "tool",
        startMs: 10,
        endMs: 20,
        toolName: "t",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /Filter timeline rows/ }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Tool" }),
    );
    expect(
      screen.getByRole("button", { name: /Filter timeline rows: Tool/ }),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole("button", { name: "Reset trace view" }),
    ).not.toBeInTheDocument();
  });

  it("renders stacked input and output on span selection", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 20,
        toolName: "read_me",
        toolCallId: "tc-101",
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-101",
                toolName: "read_me",
                input: { x: 1 },
              },
            ],
          },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Tool · read_me/i }));
    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).queryByRole("tablist")).not.toBeInTheDocument();
    expect(within(pane).getByText("Input")).toBeInTheDocument();
    expect(within(pane).getByText("Output")).toBeInTheDocument();
  });

  it("selects a row from the trailing duration cell", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 20,
        toolName: "read_me",
        toolCallId: "tc-102",
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-102",
                toolName: "read_me",
                input: { x: 1 },
              },
            ],
          },
        ]}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();
    await user.click(within(toolRow!).getByTestId("trace-row-duration-hit"));
    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByText("Tool · read_me")).toBeInTheDocument();
  });

  it("selects a row from the timeline bar hit area", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 20,
        toolName: "read_me",
        toolCallId: "tc-103",
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-103",
                toolName: "read_me",
                input: { x: 1 },
              },
            ],
          },
        ]}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();

    await user.click(within(toolRow!).getByTestId("trace-row-bar-hit"));

    const pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByText("Tool · read_me")).toBeInTheDocument();
  });

  it("captures row selection only once when clicking the label button", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 0,
        endMs: 20,
        toolName: "read_me",
        toolCallId: "tc-104",
      },
    ];
    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-104",
                toolName: "read_me",
                input: { x: 1 },
              },
            ],
          },
        ]}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();

    await user.click(within(toolRow!).getByTestId("trace-row-label-button"));

    expect(mockCapture).toHaveBeenCalledTimes(1);
    expect(mockCapture).toHaveBeenCalledWith(
      "trace_span_clicked",
      expect.objectContaining({
        span_kind: "span",
      }),
    );
  });

  it("labels generic LLM spans as Agent and keeps tokens out of the inline row text", () => {
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-a",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 500,
        promptIndex: 0,
        modelId: "openai/gpt-5.4-nano",
        stepIndex: 0,
        totalTokens: 100,
      },
      {
        id: "llm-b",
        name: "openai/gpt-5.4-nano · response",
        category: "llm",
        startMs: 600,
        endMs: 1200,
        promptIndex: 0,
        modelId: "openai/gpt-5.4-nano",
        stepIndex: 1,
        totalTokens: 200,
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const rows = screen.getAllByTestId("trace-row");
    const llmRows = rows.filter((el) => el.textContent?.includes("Agent"));
    expect(llmRows.length).toBeGreaterThanOrEqual(2);
    expect(llmRows.some((el) => el.textContent?.includes("100 tok"))).toBe(
      false,
    );
    const firstLlmRow = llmRows.find((el) => el.textContent?.includes("Agent"));
    expect(firstLlmRow).toBeTruthy();
    const firstLlmLabelButton = within(firstLlmRow!).getByTestId(
      "trace-row-label-button",
    );
    expect(firstLlmLabelButton).not.toHaveTextContent(/100 tok/);
    expect(firstLlmLabelButton).not.toHaveTextContent(/500ms/);
    const firstLlmDuration = screen
      .getAllByTestId("trace-row-duration-hit")
      .find((el) => el.textContent?.includes("500ms"));
    expect(firstLlmDuration).toBeTruthy();
    expect(firstLlmDuration).toHaveTextContent("500ms");
    expect(
      rows.some((el) => el.textContent?.includes("openai/gpt-5.4-nano")),
    ).toBe(false);
  });

  it("shows user message as prompt row label without an inline token subtitle", () => {
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-1",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 400,
        promptIndex: 0,
        modelId: "anthropic/claude-3-haiku",
        totalTokens: 50,
      },
      {
        id: "tool-1",
        name: "grep",
        category: "tool",
        startMs: 400,
        endMs: 800,
        promptIndex: 0,
        toolName: "grep",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "find it" }]}
      />,
    );

    // User message should be promoted to the primary label
    const promptRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes('User: "find it"'));
    expect(promptRow).toBeTruthy();
    expect(promptRow!).toHaveClass("trace-waterfall-row-selected");
    expect(within(promptRow!).getByTestId("trace-row-bar-hit")).not.toHaveClass(
      "trace-waterfall-row-selected",
    );
    const promptLabelButton = within(promptRow!).getByTestId(
      "trace-row-label-button",
    );
    expect(promptLabelButton).not.toHaveTextContent(/50 tok/);
    expect(promptLabelButton).not.toHaveTextContent(/800ms/);
    const promptDuration = screen
      .getAllByTestId("trace-row-duration-hit")
      .find((el) => el.textContent?.includes("800ms"));
    expect(promptDuration).toBeTruthy();
    expect(promptDuration).toHaveTextContent("800ms");
    expect(promptRow!.textContent).not.toMatch(/1 LLM/);
    expect(promptRow!.textContent).not.toMatch(/1 tool/);
  });

  it("reveals prompt rows using the exact user source message, even when spans start at the assistant", async () => {
    const user = userEvent.setup();
    const onRevealInTranscript = vi.fn();
    const spans: EvalTraceSpan[] = [
      {
        id: "step-1",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 400,
        promptIndex: 0,
        messageStartIndex: 1,
        messageEndIndex: 2,
      },
      {
        id: "tool-1",
        parentId: "step-1",
        name: "read_me",
        category: "tool",
        startMs: 50,
        endMs: 200,
        promptIndex: 0,
        toolName: "read_me",
        toolCallId: "call-1",
        messageStartIndex: 1,
        messageEndIndex: 2,
      },
    ];
    const transcriptMessages = [
      { role: "user" as const, content: "Draw me a diagram" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "call-1",
            toolName: "read_me",
            input: { path: "README.md" },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "call-1",
            toolName: "read_me",
            output: "done",
          },
        ],
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
        onRevealInTranscript={onRevealInTranscript}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    expect(onRevealInTranscript).toHaveBeenCalledWith({
      focusSourceIndex: 0,
      highlightSourceIndices: [0],
    });
  });

  it("emits canonical reveal selections for tool and llm rows", async () => {
    const user = userEvent.setup();
    const onRevealInTranscript = vi.fn();
    const spans: EvalTraceSpan[] = [
      {
        id: "step-1",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 500,
        promptIndex: 0,
        messageStartIndex: 1,
        messageEndIndex: 3,
      },
      {
        id: "tool-1",
        parentId: "step-1",
        name: "read_me",
        category: "tool",
        startMs: 50,
        endMs: 200,
        promptIndex: 0,
        toolName: "read_me",
        toolCallId: "call-1",
        messageStartIndex: 1,
        messageEndIndex: 2,
      },
      {
        id: "llm-1",
        parentId: "step-1",
        name: "Model response",
        category: "llm",
        startMs: 200,
        endMs: 500,
        promptIndex: 0,
        messageStartIndex: 1,
        messageEndIndex: 3,
      },
    ];
    const transcriptMessages = [
      { role: "user" as const, content: "Need docs" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "call-1",
            toolName: "read_me",
            input: { path: "README.md" },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "call-1",
            toolName: "read_me",
            output: "done",
          },
        ],
      },
      { role: "assistant" as const, content: "Summary ready" },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
        onRevealInTranscript={onRevealInTranscript}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Tool · read_me/i }));
    await user.click(screen.getByRole("button", { name: "Reveal in Chat" }));
    expect(onRevealInTranscript).toHaveBeenLastCalledWith({
      focusSourceIndex: 1,
      highlightSourceIndices: [1, 2],
    });

    await user.click(getTraceRowLabelButtonContaining("Summary ready"));
    await user.click(screen.getByRole("button", { name: "Reveal in Chat" }));
    expect(onRevealInTranscript).toHaveBeenLastCalledWith({
      focusSourceIndex: 1,
      highlightSourceIndices: [1, 2, 3],
    });
  });

  it("shows wall-clock timestamps and token counts in row hover metadata", async () => {
    const user = userEvent.setup();
    const traceStartedAtMs = Date.parse("2026-03-30T02:35:00.000Z");
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-1",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 400,
        promptIndex: 0,
        modelId: "openai/gpt-5.4-mini",
        inputTokens: 223,
        outputTokens: 38,
        totalTokens: 261,
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          { role: "user", content: "Draw me a simple flowchart" },
        ]}
        traceStartedAtMs={traceStartedAtMs}
        traceEndedAtMs={traceStartedAtMs + 400}
      />,
    );

    const promptRow = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        el.textContent?.includes('User: "Draw me a simple flowchart"'),
      );
    expect(promptRow).toBeTruthy();

    await user.hover(promptRow!);

    const hoverContent = await screen.findByTestId("trace-row-hover-content");
    expect(hoverContent).toHaveAttribute("data-placement", "bottom");

    const hoverCard = await screen.findByTestId("trace-row-hover-card");
    expect(within(hoverCard).getByText("Time")).toBeTruthy();
    expect(within(hoverCard).getByText("Start")).toBeTruthy();
    expect(within(hoverCard).getByText("Tokens")).toBeTruthy();
    expect(within(hoverCard).getByText("Input")).toBeTruthy();
    expect(
      within(hoverCard).getByTestId("trace-row-hover-start"),
    ).toHaveTextContent(new Date(traceStartedAtMs).toLocaleString());
    expect(
      within(hoverCard).getByTestId("trace-row-hover-end"),
    ).toHaveTextContent(new Date(traceStartedAtMs + 400).toLocaleString());
    expect(
      within(hoverCard).getByTestId("trace-row-hover-input-tokens"),
    ).toHaveTextContent("223");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-output-tokens"),
    ).toHaveTextContent("38");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-total-tokens"),
    ).toHaveTextContent("261");
  });

  it("shows row hover metadata when a row control receives focus", async () => {
    const traceStartedAtMs = Date.parse("2026-03-30T02:35:00.000Z");
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-1",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 400,
        promptIndex: 0,
        modelId: "openai/gpt-5.4-mini",
        inputTokens: 223,
        outputTokens: 38,
        totalTokens: 261,
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[
          { role: "user", content: "Draw me a simple flowchart" },
        ]}
        traceStartedAtMs={traceStartedAtMs}
        traceEndedAtMs={traceStartedAtMs + 400}
      />,
    );

    const promptRow = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        el.textContent?.includes('User: "Draw me a simple flowchart"'),
      );
    expect(promptRow).toBeTruthy();

    fireEvent.focus(within(promptRow!).getByTestId("trace-row-label-button"));

    const hoverCard = await screen.findByTestId("trace-row-hover-card");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-total-tokens"),
    ).toHaveTextContent("261");
  });

  it("shows hover metadata fallbacks when timestamps or token counts are missing", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "tool-a",
        name: "read_me",
        category: "tool",
        startMs: 100,
        endMs: 220,
        toolName: "read_me",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();

    await user.hover(toolRow!);

    const hoverContent = await screen.findByTestId("trace-row-hover-content");
    expect(hoverContent).toHaveAttribute("data-placement", "top");

    const hoverCard = await screen.findByTestId("trace-row-hover-card");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-start"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-end"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-input-tokens"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-output-tokens"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-total-tokens"),
    ).toHaveTextContent("—");
  });

  it("toggles a prompt chevron without changing another selected row", async () => {
    const user = userEvent.setup();
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-1",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 100,
        promptIndex: 0,
      },
      {
        id: "llm-2",
        name: "Model response",
        category: "llm",
        startMs: 100,
        endMs: 200,
        promptIndex: 1,
      },
    ];
    const transcriptMessages = [
      { role: "user" as const, content: "first turn" },
      { role: "assistant" as const, content: "first answer" },
      { role: "user" as const, content: "second turn" },
      { role: "assistant" as const, content: "second answer" },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    expect(screen.getAllByTestId("trace-row")).toHaveLength(4);

    const secondPrompt = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        within(el).queryByRole("button", { name: "Collapse Prompt 2" }),
      );
    expect(secondPrompt).toBeTruthy();

    await user.click(
      within(secondPrompt!).getByTestId("trace-row-label-button"),
    );

    const secondPromptSelected = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        within(el).queryByRole("button", { name: "Collapse Prompt 2" }),
      );
    expect(secondPromptSelected).toBeTruthy();
    expect(secondPromptSelected!).toHaveClass("trace-waterfall-row-selected");

    const firstPrompt = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        within(el).queryByRole("button", { name: "Collapse Prompt 1" }),
      );
    expect(firstPrompt).toBeTruthy();

    await user.click(
      within(firstPrompt!).getByRole("button", { name: "Collapse Prompt 1" }),
    );

    expect(screen.getAllByTestId("trace-row")).toHaveLength(3);

    const firstPromptAfter = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        within(el).queryByRole("button", { name: "Expand Prompt 1" }),
      );
    const secondPromptAfter = screen
      .getAllByTestId("trace-row")
      .find((el) =>
        within(el).queryByRole("button", { name: "Collapse Prompt 2" }),
      );

    expect(firstPromptAfter).toBeTruthy();
    expect(secondPromptAfter).toBeTruthy();
    expect(firstPromptAfter!).not.toHaveClass("trace-waterfall-row-selected");
    expect(secondPromptAfter!).toHaveClass("trace-waterfall-row-selected");
    expect(
      within(firstPromptAfter!).getByRole("button", {
        name: "Expand Prompt 1",
      }),
    ).toBeInTheDocument();
  });

  it("does NOT inherit LLM token counts onto tool row hover card", async () => {
    const user = userEvent.setup();
    const traceStartedAtMs = Date.parse("2026-03-30T02:35:00.000Z");
    const spans: EvalTraceSpan[] = [
      {
        id: "step-0-llm",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 300,
        promptIndex: 0,
        stepIndex: 0,
        inputTokens: 50,
        outputTokens: 12,
        totalTokens: 62,
      },
      {
        id: "tool-read",
        name: "read_me",
        category: "tool",
        startMs: 300,
        endMs: 350,
        promptIndex: 0,
        stepIndex: 0,
        toolName: "read_me",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={[{ role: "user", content: "hi" }]}
        traceStartedAtMs={traceStartedAtMs}
        traceEndedAtMs={traceStartedAtMs + 350}
      />,
    );

    const toolRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("read_me"));
    expect(toolRow).toBeTruthy();

    await user.hover(toolRow!);

    const hoverCard = await screen.findByTestId("trace-row-hover-card");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-input-tokens"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-output-tokens"),
    ).toHaveTextContent("—");
    expect(
      within(hoverCard).getByTestId("trace-row-hover-total-tokens"),
    ).toHaveTextContent("—");
  });

  it("LLM span INPUT includes full prior conversation (system + users), not just messages inside messageStartIndex", async () => {
    const user = userEvent.setup();
    const transcriptMessages = [
      { role: "system" as const, content: "You are a helpful assistant." },
      { role: "user" as const, content: "first turn" },
      { role: "assistant" as const, content: "ack" },
      { role: "user" as const, content: "second turn" },
      { role: "assistant" as const, content: "final answer" },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-2",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 200,
        promptIndex: 0,
        stepIndex: 1,
        messageStartIndex: 4,
        messageEndIndex: 4,
        modelId: "anthropic/claude-3-haiku",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    await user.click(getTraceRowLabelButtonContaining("Agent:"));
    const pane = screen.getByTestId("trace-detail-pane");
    const inputPreview = within(pane).getAllByTestId("json-editor")[0];
    const inputJson = inputPreview.textContent ?? "";
    expect(inputJson).toContain("You are a helpful assistant.");
    expect(inputJson).toContain("first turn");
    expect(inputJson).toContain("second turn");
    expect(inputJson).toContain("ack");
    expect(inputJson).not.toContain("final answer");
  });

  it("LLM span INPUT shows None when the span begins at assistant message index 0", async () => {
    const user = userEvent.setup();
    const transcriptMessages = [
      { role: "assistant" as const, content: "no prior context" },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-0",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 100,
        messageStartIndex: 0,
        messageEndIndex: 0,
        modelId: "openai/gpt-4",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    await user.click(getTraceRowLabelButtonContaining("Agent:"));
    const pane = screen.getByTestId("trace-detail-pane");
    const inputSection = within(pane)
      .getByText("Input")
      .closest("div")?.parentElement;
    expect(inputSection).toBeTruthy();
    expect(within(inputSection!).getByText("None")).toBeInTheDocument();
  });

  it("LLM span INPUT includes tool results and prior assistant tool calls when range is only the final assistant", async () => {
    const user = userEvent.setup();
    const transcriptMessages = [
      { role: "user" as const, content: "please invoke the tool" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "call-1",
            toolName: "lookup",
            input: { q: "x" },
          },
        ],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool-result" as const,
            toolCallId: "call-1",
            toolName: "lookup",
            result: { content: [{ type: "text" as const, text: "lookup ok" }] },
          },
        ],
      },
      { role: "assistant" as const, content: "here is the summary" },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-after-tool",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 300,
        messageStartIndex: 3,
        messageEndIndex: 3,
        modelId: "anthropic/claude-3-haiku",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    await user.click(getTraceRowLabelButtonContaining("Agent:"));
    const pane = screen.getByTestId("trace-detail-pane");
    const inputPreview = within(pane).getAllByTestId("json-editor")[0];
    const inputJson = inputPreview.textContent ?? "";
    expect(inputJson).toContain("please invoke the tool");
    expect(inputJson).toContain("lookup");
    expect(inputJson).toContain("lookup ok");
    expect(inputJson).not.toContain("here is the summary");
  });

  it("LLM span row shows Calling … when assistant message is tool-call only", () => {
    const transcriptMessages = [
      { role: "user" as const, content: "read the file" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "call-rm",
            toolName: "read_me",
            input: { path: "README.md" },
          },
        ],
      },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-tools-only",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 200,
        messageStartIndex: 1,
        messageEndIndex: 1,
        modelId: "anthropic/claude-3-haiku",
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    expect(
      getTraceRowLabelButtonContaining("Agent · Calling read_me"),
    ).toBeInTheDocument();
  });

  it("LLM span row prefers assistant text over tool calls in the same message", () => {
    const transcriptMessages = [
      { role: "user" as const, content: "go" },
      {
        role: "assistant" as const,
        content: [
          { type: "text" as const, text: "I'll fetch that." },
          {
            type: "tool-call" as const,
            toolCallId: "call-rm",
            toolName: "read_me",
            input: {},
          },
        ],
      },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-text-and-tool",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 200,
        messageStartIndex: 1,
        messageEndIndex: 1,
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    expect(
      getTraceRowLabelButtonContaining(`Agent: "I'll fetch that."`),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Calling read_me/i }),
    ).not.toBeInTheDocument();
  });

  it("LLM span row lists multiple tool calls in Calling … preview", () => {
    const transcriptMessages = [
      { role: "user" as const, content: "do both" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "a",
            toolName: "read_me",
            input: {},
          },
          {
            type: "tool-call" as const,
            toolCallId: "b",
            toolName: "create_view",
            input: {},
          },
        ],
      },
    ];
    const spans: EvalTraceSpan[] = [
      {
        id: "llm-multi-tool",
        name: "Model response",
        category: "llm",
        startMs: 0,
        endMs: 200,
        messageStartIndex: 1,
        messageEndIndex: 1,
      },
    ];

    render(
      <TraceTimeline
        recordedSpans={spans}
        transcriptMessages={transcriptMessages}
      />,
    );

    expect(
      getTraceRowLabelButtonContaining("Agent · Calling read_me, create_view"),
    ).toBeInTheDocument();
  });

  it("keeps the selected prompt row when only span timings change (live preview)", () => {
    const spansA: EvalTraceSpan[] = [
      {
        id: "p0-step",
        name: "Step 1",
        category: "step",
        startMs: 0,
        endMs: 100,
        promptIndex: 0,
        stepIndex: 0,
        status: "ok",
      },
      {
        id: "p0-llm",
        parentId: "p0-step",
        name: "Agent",
        category: "llm",
        startMs: 0,
        endMs: 100,
        promptIndex: 0,
        stepIndex: 0,
        status: "ok",
        messageStartIndex: 0,
        messageEndIndex: 0,
      },
      {
        id: "p1-step",
        name: "Step 1",
        category: "step",
        startMs: 100,
        endMs: 200,
        promptIndex: 1,
        stepIndex: 0,
        status: "ok",
      },
      {
        id: "p1-llm",
        parentId: "p1-step",
        name: "Agent",
        category: "llm",
        startMs: 100,
        endMs: 200,
        promptIndex: 1,
        stepIndex: 0,
        status: "ok",
        messageStartIndex: 2,
        messageEndIndex: 2,
      },
    ];
    const transcript = [
      { role: "user", content: "draw a dog" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "save checkpoint" },
    ];
    const { rerender } = render(
      <TraceTimeline recordedSpans={spansA} transcriptMessages={transcript} />,
    );

    const secondPrompt = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes('User: "save checkpoint"'));
    expect(secondPrompt).toBeTruthy();
    fireEvent.click(
      within(secondPrompt!).getByTestId("trace-row-label-button"),
    );
    expect(secondPrompt!).toHaveClass("trace-waterfall-row-selected");

    const spansB = spansA.map((s) => ({ ...s, endMs: s.endMs + 400 }));
    rerender(
      <TraceTimeline recordedSpans={spansB} transcriptMessages={transcript} />,
    );

    const secondAfter = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes('User: "save checkpoint"'));
    expect(secondAfter).toBeTruthy();
    expect(secondAfter!).toHaveClass("trace-waterfall-row-selected");
  });
});

describe("TraceTimeline interaction rows", () => {
  const toolSpan: EvalTraceSpan = {
    id: "tool-a",
    name: "search-products",
    category: "tool",
    startMs: 100,
    endMs: 220,
    toolCallId: "tc-1",
    toolName: "search-products",
  };

  function interaction(
    over: Partial<EvalTraceBrowserInteractionStepView> = {},
  ): EvalTraceBrowserInteractionStepView {
    return {
      toolCallId: "tc-1",
      stepIndex: 0,
      promptIndex: 0,
      action: "left_click",
      source: "scripted",
      locatorLabel: 'button "Add to cart"',
      elapsedMs: 12,
      ts: 1,
      ok: true,
      ...over,
    };
  }

  it("renders a synthetic interaction row nested under its tool span", () => {
    render(
      <TraceTimeline
        recordedSpans={[toolSpan]}
        interactionSteps={[interaction()]}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const interactionRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("Interact"));
    expect(interactionRow).toBeTruthy();
    expect(interactionRow!.textContent).toContain("Add to cart");
  });

  it("renders even when traceStartedAtMs is null (no NaN crash)", () => {
    expect(() =>
      render(
        <TraceTimeline
          recordedSpans={[toolSpan]}
          interactionSteps={[interaction()]}
          traceStartedAtMs={null}
          transcriptMessages={[{ role: "user", content: "hi" }]}
        />,
      ),
    ).not.toThrow();
    expect(
      screen
        .getAllByTestId("trace-row")
        .some((el) => el.textContent?.includes("Interact")),
    ).toBe(true);
  });

  it("renders each click once even when the tool span is double-emitted", () => {
    // The recorded trace can carry two `tool` spans for one tool call (known
    // span double-emit). The interaction must attach to the first only.
    const dupTool: EvalTraceSpan = {
      id: "tool-a2",
      name: "search-products",
      category: "tool",
      startMs: 120,
      endMs: 240,
      toolCallId: "tc-1",
      toolName: "search-products",
    };
    render(
      <TraceTimeline
        recordedSpans={[toolSpan, dupTool]}
        interactionSteps={[interaction()]}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const interactionRows = screen
      .getAllByTestId("trace-row")
      .filter((el) => el.textContent?.includes("Interact"));
    expect(interactionRows).toHaveLength(1);
  });

  it("shows the interaction verdict in the detail pane when selected", async () => {
    const user = userEvent.setup();
    render(
      <TraceTimeline
        recordedSpans={[toolSpan]}
        interactionSteps={[interaction({ ok: false })]}
        transcriptMessages={[{ role: "user", content: "hi" }]}
      />,
    );

    const interactionRow = screen
      .getAllByTestId("trace-row")
      .find((el) => el.textContent?.includes("Interact"));
    await user.click(interactionRow!);

    const detail = screen.getByTestId("trace-detail-pane");
    expect(detail.textContent).toContain("Failed");
  });
});


describe("combined chat transcript projection", () => {
  it("uses prompt ordinals and exact tool IDs without inventing LLM segment details", async () => {
    const user = userEvent.setup();
    const onReveal = vi.fn();
    render(<TraceTimeline projectedMessages expandedPromptIds={new Set(["prompt-0", "prompt-5"])} onRevealInTranscript={onReveal} recordedSpans={[
      { id: "llm", category: "llm", name: "copilot-model", promptIndex: 0, startMs: 0, endMs: 100, messageStartIndex: 3, messageEndIndex: 3 },
      { id: "allowed", category: "tool", name: "record_write", toolCallId: "allowed", promptIndex: 0, startMs: 10, endMs: 11, messageStartIndex: 4 },
      { id: "legacy", category: "tool", name: "record_write", promptIndex: 0, startMs: 100, endMs: 110, messageStartIndex: 4 },
      { id: "missing", category: "llm", name: "missing prompt", promptIndex: 5, startMs: 110, endMs: 220, messageStartIndex: 0 },
    ]} transcriptMessages={[
      { role: "user", content: "Write approved marker" },
      { role: "assistant", content: [{ type: "tool-call", toolName: "record_write", toolCallId: "allowed", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "record_write", toolCallId: "allowed", output: { type: "json", value: { result: "approved-output" } } }] },
      { role: "user", content: "Write denied marker" },
      { role: "assistant", content: [{ type: "tool-call", toolName: "record_write", toolCallId: "denied", input: { marker: "denied-marker" } }, { type: "text", text: "wrong-next-turn-answer" }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "record_write", toolCallId: "denied", output: { type: "json", value: { result: "denied-output" } } }] },
      { role: "user", content: "A fresh runtime reuses a call ID" },
      { role: "assistant", content: [{ type: "tool-call", toolName: "record_write", toolCallId: "allowed", input: { marker: "reused-marker" } }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "record_write", toolCallId: "allowed", output: { type: "json", value: { result: "reused-output" } } }] },
    ]} />);
    expect(screen.getByRole("button", { name: 'User: "Write approved marker"' })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /wrong-next-turn-answer/ })).not.toBeInTheDocument();
    const toolRows = screen.getAllByTestId("trace-row").filter((row) => row.textContent?.includes("Tool · record_write"));
    for (const row of toolRows) {
      expect(row.textContent).not.toContain("denied-output");
      expect(row.textContent).not.toContain("reused-output");
    }
    await user.click(getTraceRowLabelButtonContaining("model"));
    let pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByText(/Message details are unavailable/)).toBeInTheDocument();
    expect(within(pane).queryByRole("button", { name: "Reveal in Chat" })).not.toBeInTheDocument();
    expect(within(pane).queryByText("Input")).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Tool · record_write" })[0]);
    pane = screen.getByTestId("trace-detail-pane");
    expect(pane.textContent).toContain("{}");
    expect(pane.textContent).toContain("approved-output");
    expect(pane.textContent).not.toContain("denied-marker");
    expect(pane.textContent).not.toContain("denied-output");
    expect(pane.textContent).not.toContain("reused-output");
    await user.click(within(pane).getByRole("button", { name: "Reveal in Chat" }));
    expect(onReveal).toHaveBeenLastCalledWith({ focusSourceIndex: 1, highlightSourceIndices: [1, 2] });
    await user.click(screen.getAllByRole("button", { name: "Tool · record_write" })[1]);
    pane = screen.getByTestId("trace-detail-pane");
    expect(within(pane).getByText(/Message details are unavailable/)).toBeInTheDocument();
    expect(pane.textContent).not.toContain("denied-output");
    await user.click(getTraceRowLabelButtonContaining("Prompt 6"));
    pane = screen.getByTestId("trace-detail-pane");
    expect(pane.textContent).not.toContain("Write approved marker");
    expect(within(pane).queryByRole("button", { name: "Reveal in Chat" })).not.toBeInTheDocument();
  });
});
