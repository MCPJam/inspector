import { Profiler, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  render,
  screen,
  fireEvent,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { TraceViewer } from "../trace-viewer";
import { adaptTraceToUiMessages } from "../trace-viewer-adapter";
import {
  ScenarioHostStyleProvider,
  useScenarioHostStyle,
} from "@/contexts/scenario-client-style-context";
import {
  ActiveHostCapsResolverProvider,
  useActiveHostCapsResolver,
} from "@/contexts/active-host-client-capabilities-context";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";

vi.mock("@/lib/host-compat/use-host-catalog", () => ({
  useHostCatalog: () => ({ catalog: null }),
}));

vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => (
    <div data-testid="resizable-panel-group">{children}</div>
  ),
  ResizablePanel: ({ children }: { children: ReactNode }) => (
    <div data-testid="resizable-panel">{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}));

const {
  mockMessageView,
  mockJsonEditor,
  mockScrollToBottom,
  mockStickToBottomContext,
} = vi.hoisted(() => ({
  mockMessageView: vi.fn(),
  mockJsonEditor: vi.fn(),
  mockScrollToBottom: vi.fn(),
  mockStickToBottomContext: { isAtBottom: true },
}));

vi.mock("use-stick-to-bottom", () => {
  const StickToBottomComponent = ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <div data-testid="stick-to-bottom" className={className}>
      {children}
    </div>
  );
  StickToBottomComponent.Content = ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <div data-testid="stick-to-bottom-content" className={className}>
      {children}
    </div>
  );

  return {
    StickToBottom: StickToBottomComponent,
    useStickToBottomContext: () => ({
      isAtBottom: mockStickToBottomContext.isAtBottom,
      scrollToBottom: mockScrollToBottom,
    }),
  };
});

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: string }) => unknown) =>
    selector({ themeMode: "light" }),
}));

vi.mock("@/lib/provider-registry", async (orig) => ({
  ...(await orig<typeof import("@/lib/provider-registry")>()),
  getProviderLogo: () => null,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: (props: {
    value: unknown;
    height?: string;
    viewOnly?: boolean;
  }) => {
    mockJsonEditor(props);
    return <div data-testid="json-editor">{JSON.stringify(props.value)}</div>;
  },
  ScrollableJsonView: ({ value }: { value: unknown }) => (
    <div data-testid="json-editor">{JSON.stringify(value)}</div>
  ),
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}));

vi.mock("@/components/chat-v2/thread/message-view", () => ({
  MessageView: (props: Record<string, unknown>) => {
    mockMessageView(props);
    const message = props.message as {
      id: string;
      role: string;
      parts: unknown[];
    };
    return (
      <div
        data-testid="message-view"
        data-host-style={useScenarioHostStyle() ?? "ambient-null"}
        data-host-caps={JSON.stringify(useActiveHostCapsResolver()())}
        data-message-id={message.id}
        data-role={message.role}
      >
        {message.parts?.map((part: any, i: number) => (
          <div
            key={i}
            data-testid={`part-${part.type}`}
            data-part-type={part.type}
          >
            {part.type === "text" ? part.text : null}
          </div>
        ))}
      </div>
    );
  },
}));

const simpleTextTrace = {
  messages: [
    { role: "user", content: "Hello" },
    {
      role: "assistant",
      content: [{ type: "text", text: "Hi there!" }],
    },
  ],
};

const userOnlyTrace = {
  messages: [{ role: "user", content: "Hello" }],
};

const reasoningTrace = {
  messages: [
    {
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "Thinking through the tool choice.",
          state: "done",
        },
        {
          type: "text",
          text: "I should call the server listing tool.",
        },
      ],
    },
  ],
};

const toolTrace = {
  messages: [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: "create_view",
          input: { title: "Flow" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "create_view",
          output: { type: "json", value: { ok: true } },
        },
      ],
    },
  ],
};

const widgetSnapshotTrace = {
  ...toolTrace,
  widgetSnapshots: [
    {
      toolCallId: "call-1",
      toolName: "create_view",
      protocol: "mcp-apps" as const,
      serverId: "server-1",
      resourceUri: "ui://widget/create-view.html",
      toolMetadata: {
        ui: { resourceUri: "ui://widget/create-view.html" },
      },
      widgetCsp: null,
      widgetPermissions: null,
      widgetPermissive: true,
      prefersBorder: true,
      widgetHtmlUrl: "https://storage.example.com/widget.html",
    },
  ],
};

const waterfallTrace = {
  traceVersion: 1 as const,
  messages: [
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
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-docs",
          toolName: "read_docs",
          output: {
            type: "json",
            value: { ok: true, pages: 3 },
          },
        },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Telemetry docs loaded." }],
    },
    { role: "user", content: "Summarize it" },
    {
      role: "assistant",
      content: [{ type: "text", text: "Summary ready." }],
    },
  ],
  spans: [
    {
      id: "p0-step0",
      name: "Step 1",
      category: "step" as const,
      startMs: 0,
      endMs: 120,
      promptIndex: 0,
      stepIndex: 0,
      status: "ok" as const,
      modelId: "gpt-4o",
      inputTokens: 20,
      outputTokens: 12,
      totalTokens: 32,
      messageStartIndex: 1,
      messageEndIndex: 3,
    },
    {
      id: "p0-llm0",
      parentId: "p0-step0",
      name: "LLM",
      category: "llm" as const,
      startMs: 0,
      endMs: 50,
      promptIndex: 0,
      stepIndex: 0,
      status: "ok" as const,
      modelId: "gpt-4o",
      messageStartIndex: 1,
      messageEndIndex: 3,
    },
    {
      id: "p0-tool0",
      parentId: "p0-step0",
      name: "read_docs",
      category: "tool" as const,
      startMs: 40,
      endMs: 90,
      promptIndex: 0,
      stepIndex: 0,
      status: "ok" as const,
      toolCallId: "call-docs",
      toolName: "read_docs",
      serverId: "docs-server",
      messageStartIndex: 1,
      messageEndIndex: 2,
    },
    {
      id: "p1-step0",
      name: "Step 1",
      category: "step" as const,
      startMs: 140,
      endMs: 260,
      promptIndex: 1,
      stepIndex: 0,
      status: "error" as const,
      modelId: "gpt-4.1",
      messageStartIndex: 5,
      messageEndIndex: 5,
    },
    {
      id: "p1-llm0",
      parentId: "p1-step0",
      name: "LLM",
      category: "llm" as const,
      startMs: 140,
      endMs: 240,
      promptIndex: 1,
      stepIndex: 0,
      status: "error" as const,
      modelId: "gpt-4.1",
      messageStartIndex: 5,
      messageEndIndex: 5,
    },
    {
      id: "p1-err0",
      parentId: "p1-step0",
      name: "Generation error",
      category: "error" as const,
      startMs: 240,
      endMs: 260,
      promptIndex: 1,
      stepIndex: 0,
      status: "error" as const,
      messageStartIndex: 5,
      messageEndIndex: 5,
    },
  ],
};

function openChatTab() {
  fireEvent.click(screen.getByTitle("Chat view"));
}

// TraceViewer now defaults to the Chat tab; timeline-focused tests open Trace first.
function openTraceTab() {
  fireEvent.click(screen.getByTitle("Trace"));
}

async function getTraceWaterfallRegion() {
  return screen.findByRole("region", {
    name: /Trace timeline/i,
  });
}

const originalResizeObserver = global.ResizeObserver;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalCancelAnimationFrame = window.cancelAnimationFrame;

class ControlledResizeObserver {
  static instances: ControlledResizeObserver[] = [];

  callback: ResizeObserverCallback;
  observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ControlledResizeObserver.instances.push(this);
  }

  observe = vi.fn((element: Element) => {
    this.observed.add(element);
  });

  unobserve = vi.fn((element: Element) => {
    this.observed.delete(element);
  });

  disconnect = vi.fn(() => {
    this.observed.clear();
  });

  trigger(elements?: Element[]) {
    const targets = (elements ?? Array.from(this.observed)).filter((element) =>
      this.observed.has(element),
    );
    if (targets.length === 0) return;

    this.callback(
      targets.map(
        (target) =>
          ({
            target,
            contentRect: target.getBoundingClientRect(),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          } as ResizeObserverEntry),
      ),
      this as unknown as ResizeObserver,
    );
  }

  static latest() {
    return ControlledResizeObserver.instances[
      ControlledResizeObserver.instances.length - 1
    ];
  }

  static reset() {
    ControlledResizeObserver.instances = [];
  }
}

function installTimerBackedAnimationFrame() {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    return window.setTimeout(() => callback(performance.now()), 0);
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((handle) => {
    window.clearTimeout(handle);
  });
}

function mockElementRect(
  element: Element,
  {
    top,
    height,
    left = 0,
    width = 400,
  }: {
    top: number;
    height: number;
    left?: number;
    width?: number;
  },
) {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      top,
      bottom: top + height,
      left,
      right: left + width,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

function renderInScrollHost(ui: ReactNode) {
  const scrollHost = document.createElement("div");
  scrollHost.setAttribute("data-testid", "trace-scroll-host");
  scrollHost.style.overflowY = "auto";
  document.body.appendChild(scrollHost);

  const root = document.createElement("div");
  scrollHost.appendChild(root);

  const scrollTo = vi.fn();
  Object.defineProperty(scrollHost, "clientHeight", {
    configurable: true,
    value: 200,
  });
  Object.defineProperty(scrollHost, "scrollHeight", {
    configurable: true,
    value: 1200,
  });
  Object.defineProperty(scrollHost, "scrollTop", {
    configurable: true,
    writable: true,
    value: 0,
  });
  Object.defineProperty(scrollHost, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  mockElementRect(scrollHost, { top: 100, height: 200 });

  return {
    scrollHost,
    scrollTo,
    ...render(ui, { container: root }),
  };
}

describe("TraceViewer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStickToBottomContext.isAtBottom = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
    global.ResizeObserver = originalResizeObserver;
    ControlledResizeObserver.reset();
    document
      .querySelectorAll('[data-testid="trace-scroll-host"]')
      .forEach((node) => node.remove());
  });

  it("defaults to Chat tab", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={100} />);
    expect(await screen.findByTestId("trace-viewer-chat")).toBeInTheDocument();
  });

  it("timeline shows no data when no spans and zero estimated duration", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={0} />);
    openTraceTab();
    expect(
      await screen.findByText("No timing data recorded for this iteration."),
    ).toBeInTheDocument();
  });

  it("shows first-request evidence and unavailable routes in Trace and Raw", async () => {
    const trace = {
      spans: [
        { id: "first", name: "Claude", category: "llm" as const, startMs: 0, endMs: 10, promptIndex: 0, harnessFirstRequest: { inlineSchemas: 3, cacheReadTokens: 400 } },
        { id: "second", name: "Claude", category: "llm" as const, startMs: 10, endMs: 20, promptIndex: 1, harnessFirstRequest: null },
      ],
    };
    render(<TraceViewer trace={trace} />);
    openTraceTab();
    fireEvent.click(screen.getByText("First runtime-to-broker request"));
    expect(screen.getByText("Cache read tokens")).toBeInTheDocument();
    expect(screen.getByText("Request details are not reported on this route.")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(screen.getByText("First runtime-to-broker request")).toBeInTheDocument();
    expect(screen.getByTestId("json-editor")).toHaveTextContent("harnessFirstRequest");
  });

  it("includes approval continuation usage in the original prompt total", async () => {
    const trace = {
      spans: [
        { id: "initial", name: "Claude", category: "llm" as const, startMs: 0, endMs: 10, promptIndex: 0, inputTokens: 10 },
        { id: "continued", name: "Claude", category: "llm" as const, startMs: 10, endMs: 20, promptIndex: 0 },
      ],
      turns: [
        { turnId: "before-approval", promptIndex: 0, durationMs: 10, usage: { inputTokens: 10, outputTokens: 2 } },
        { turnId: "after-approval", promptIndex: 0, durationMs: 10, usage: { inputTokens: 20, outputTokens: 3 } },
      ],
    };
    render(<TraceViewer trace={trace} />);
    openTraceTab();
    expect(await screen.findByText(/30 in → 5 out/)).toBeInTheDocument();
  });

  it("switching Trace, Chat, and Raw works", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={100} />);
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    openChatTab();
    expect(screen.getAllByTestId("message-view").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(screen.getByTestId("trace-viewer-raw-json")).toBeInTheDocument();
    expect(screen.queryByTestId("eval-raw-payload-inspector")).not.toBeInTheDocument();
    expect(screen.getByTestId("json-editor")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Trace"));
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
  });

  it("keeps iteration evidence tabs opt-in for other TraceViewer callers", () => {
    const steps = [{ id: "prompt", kind: "prompt" as const, prompt: "Echo" }];
    const { rerender } = render(
      <TraceViewer
        trace={simpleTextTrace}
        expectedToolCalls={[{ toolName: "echo", arguments: {} }]}
        actualToolCalls={[{ toolName: "echo", arguments: {} }]}
      />,
    );
    expect(screen.getByTestId("trace-viewer-tools-tab")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("trace-viewer-tools-tab"));
    expect(screen.getByTestId("trace-viewer-tools-layout-diff")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Request" })).not.toBeInTheDocument();

    rerender(
      <TraceViewer
        trace={simpleTextTrace}
        expectedToolCalls={[{ toolName: "echo", arguments: {} }]}
        actualToolCalls={[{ toolName: "echo", arguments: {} }]}
        evaluateIterationEvidence
      />,
    );
    expect(screen.getByTestId("trace-viewer-tools-tab")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Actual arguments" })).toBeInTheDocument();

    rerender(
      <TraceViewer
        trace={simpleTextTrace}
        steps={steps}
        forcedViewMode="steps"
      />,
    );
    expect(screen.queryByRole("button", { name: "Expand evidence for step 1" })).not.toBeInTheDocument();

    rerender(
      <TraceViewer
        trace={simpleTextTrace}
        expectedToolCalls={[{ toolName: "echo", arguments: {} }]}
        actualToolCalls={[{ toolName: "echo", arguments: {} }]}
        steps={steps}
        forcedViewMode="steps"
        evaluateIterationEvidence
      />,
    );
    expect(screen.getByRole("button", { name: "Expand evidence for step 1" })).toBeInTheDocument();
  });

  it("renders stored prompt, tool request, and result data in the Evaluate Steps inspector", () => {
    const trace = {
      prompts: [
        {
          promptIndex: 0,
          prompt: "Stored prompt",
          expectedOutput: "One result",
          expectedToolCalls: [{ toolName: "count", arguments: { key: "x" } }],
          actualToolCalls: [{ toolName: "count", arguments: { key: "x" } }],
        },
      ],
      spans: [{ id: "s-tool", name: "count", category: "tool", promptIndex: 0, toolCallId: "call-1", startMs: 0, endMs: 1 }],
      messages: [
        {
          id: "message-call",
          role: "assistant",
          content: [{ type: "tool-call", toolCallId: "call-1", input: { key: "x" } }],
        },
        {
          id: "message-result",
          role: "tool",
          content: [{ type: "tool-result", toolCallId: "call-1", output: { count: 1 } }],
        },
      ],
    } as never;
    const steps = [{ id: "prompt-1", kind: "prompt" as const, prompt: "Authored prompt" }];

    render(
      <TraceViewer
        trace={trace}
        steps={steps}
        evaluateIterationEvidence
        forcedViewMode="steps"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Expand evidence for step 1" }));
    const panel = screen.getByTestId("step-inline-inspector");

    expect(screen.getByText("Stored prompt")).toBeInTheDocument();
    expect(screen.getByText("Expected response")).toBeInTheDocument();
    expect(screen.getByText("Tool request")).toBeInTheDocument();
    expect(screen.getByText("Tool result")).toBeInTheDocument();
    expect(within(panel).getByText("Tool result").parentElement).toHaveTextContent("1");
  });

  it.each(["inset", "none"] as const)("keeps static replay unclipped with frame %s", (frame) => {
    render(<TraceViewer trace={simpleTextTrace} forcedViewMode="chat"
      hostSnapshot={{ hostStyle: "claude" }} frame={frame} hideToolbar />);
    const chat = screen.getByTestId("trace-viewer-chat");
    expect(chat.classList.contains("border")).toBe(frame === "inset");
    expect(chat).not.toHaveClass("overflow-hidden");
    expect(chat.closest(".scenario-host-shell")).not.toHaveClass("overflow-hidden");
    expect(screen.queryByTestId("stick-to-bottom")).not.toBeInTheDocument();
    expect(chat.querySelector(".max-w-4xl")).toHaveClass("px-4", "pt-8", "pb-8");
  });

  it("uses the shared stick-to-bottom shell in chat mode", () => {
    render(
      <TraceViewer trace={simpleTextTrace} forcedViewMode="chat" fillContent />,
    );

    expect(screen.getByTestId("trace-viewer-chat")).toBeInTheDocument();
    expect(screen.getByTestId("stick-to-bottom")).toBeInTheDocument();
    expect(screen.getByTestId("stick-to-bottom-content")).toBeInTheDocument();
  });

  it("shows the shared scroll-to-bottom button when chat is off bottom", () => {
    mockStickToBottomContext.isAtBottom = false;

    render(
      <TraceViewer trace={simpleTextTrace} forcedViewMode="chat" fillContent />,
    );

    fireEvent.click(
      within(screen.getByTestId("stick-to-bottom")).getByRole("button", { name: "Scroll to bottom" }),
    );

    expect(mockScrollToBottom).toHaveBeenCalledWith({
      animation: "smooth",
    });
  });

  it("leaves Raw on Escape", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={100} evaluateIterationEvidence />);
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(screen.getByTestId("trace-viewer-raw-json")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", bubbles: true });
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    expect(
      screen.queryByTestId("trace-viewer-raw-json"),
    ).not.toBeInTheDocument();
  });

  it("leaves Chat on Escape", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={100} />);
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    openChatTab();
    expect(screen.getByTestId("trace-viewer-chat")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", bubbles: true });
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    expect(screen.queryByTestId("trace-viewer-chat")).not.toBeInTheDocument();
  });

  it.each([undefined, "chat"] as const)(
    "lets the focused popover handle Escape with forced view %s",
    async (forcedViewMode) => {
      const user = userEvent.setup();
      render(
        <>
          <TraceViewer trace={simpleTextTrace} forcedViewMode={forcedViewMode} />
          <Popover>
            <PopoverTrigger>Open details</PopoverTrigger>
            <PopoverContent>Additional details</PopoverContent>
          </Popover>
        </>,
      );
      const trigger = screen.getByRole("button", { name: "Open details" });
      await user.click(trigger);
      expect(screen.getByRole("dialog")).toBeVisible();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(trigger).toHaveFocus();
      expect(screen.getByTestId("trace-viewer-chat")).toBeInTheDocument();
    },
  );

  it("shows the payload inspector in the Tools tab", async () => {
    render(
      <TraceViewer
        trace={simpleTextTrace}
        estimatedDurationMs={100}
        evaluateIterationEvidence
        expectedToolCalls={[{ toolName: "a", arguments: {} }]}
        actualToolCalls={[{ toolName: "b", arguments: { x: 1 } }]}
      />,
    );
    expect(
      await screen.findByTestId("trace-viewer-tools-tab"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("trace-viewer-tools-tab"));
    expect(
      screen.getByTestId("trace-viewer-tools-compare"),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Actual arguments" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Expected arguments" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Tool result" })).toBeInTheDocument();
  });

  it("marks a call failed by its resumed span, which the timeline hides (KES-1101)", async () => {
    render(
      <TraceViewer
        trace={{
          ...simpleTextTrace,
          traceVersion: 1 as const,
          spans: [
            {
              id: "tool-call-1",
              name: "get_my_orders",
              category: "tool" as const,
              startMs: 0,
              endMs: 1,
              status: "error" as const,
              toolCallId: "call-1",
              pause: { reason: "sign_in" as const, resumed: true as const },
            },
          ],
        }}
        estimatedDurationMs={100}
        evaluateIterationEvidence
        actualToolCalls={[
          { toolName: "get_my_orders", arguments: {}, toolCallId: "call-1" },
        ]}
      />,
    );
    fireEvent.click(await screen.findByTestId("trace-viewer-tools-tab"));
    expect(screen.getAllByText("Execution failed").length).toBeGreaterThan(0);
  });

  it("keeps missing call/output evidence explicit while loading", () => {
    render(
      <TraceViewer
        trace={simpleTextTrace}
        estimatedDurationMs={100}
        evaluateIterationEvidence
        expectedToolCalls={[{ toolName: "a", arguments: {} }]}
        actualToolCalls={[]}
        forcedViewMode="tools"
        isLoading
      />,
    );
    expect(
      screen.getByTestId("trace-viewer-tools-compare"),
    ).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Expected arguments" }));
    expect(screen.getByText("Expected call was not recorded.")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Tool result" }));
    expect(screen.getByText("No output recorded for this call.")).toBeInTheDocument();
  });

  it("shows output from the stored trace result", () => {
    render(
      <TraceViewer
        trace={{
          messages: [
            {
              role: "assistant",
              content: [
                {
                  type: "tool-call",
                  toolCallId: "call-1",
                  toolName: "read_me",
                  input: { path: "/stored" },
                },
              ],
            },
            {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: "call-1",
                  toolName: "read_me",
                  output: { type: "json", value: { marker: "stored output" } },
                },
              ],
            },
          ],
        }}
        estimatedDurationMs={100}
        evaluateIterationEvidence
        expectedToolCalls={[{ toolName: "read_me", arguments: { expected: true } }]}
        actualToolCalls={[{ toolName: "read_me", arguments: { shouldNotBeOutput: true } }]}
        forcedViewMode="tools"
      />,
    );

    const card = screen.getByTestId("tool-call-payload-card");
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Tool result" }));
    expect(within(card).getByTestId("tool-call-output-pane")).toHaveTextContent(
      "stored output",
    );
    expect(within(card).getByTestId("tool-call-output-pane")).not.toHaveTextContent(
      "shouldNotBeOutput",
    );
  });

  it("uses actual-call arguments only for the Actual tab", () => {
    const argsFirstEntry = JSON.parse(
      '{"arguments": {"path": "/x"}, "toolName": "read_me"}',
    ) as { toolName: string; arguments: Record<string, unknown> };

    expect(Object.keys(argsFirstEntry)).toEqual(["arguments", "toolName"]);

    render(
      <TraceViewer
        trace={simpleTextTrace}
        estimatedDurationMs={100}
        evaluateIterationEvidence
        expectedToolCalls={[{ toolName: "read_me", arguments: {} }]}
        actualToolCalls={[argsFirstEntry]}
        forcedViewMode="tools"
      />,
    );

    expect(
      screen.getByTestId("trace-viewer-tools-compare"),
    ).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Actual arguments" }));
    expect(screen.getByText("Actual arguments · read_me")).toBeInTheDocument();
    expect(screen.getByTestId("json-editor")).toHaveTextContent("/x");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Tool result" }));
    expect(screen.getByText("No output recorded for this call.")).toBeInTheDocument();
  });

  describe("refused calls in the Tools tab", () => {
    const reason = "Invalid input for tool get_order: expected number";
    const mark = { providerOptions: { mcpjam: { rejectedToolCall: true } } };
    const refusalThenRetry = (marked: boolean) => ({
      messages: [
        { role: "user", content: "Look up order 12345" },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "refused",
              toolName: "get_order",
              input: { order_id: "12345" },
              ...(marked ? mark : {}),
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "refused",
              toolName: "get_order",
              output: { type: "error-text", value: reason },
              ...(marked ? mark : {}),
            },
          ],
        },
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "retry",
              toolName: "get_order",
              input: { order_id: 12345 },
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "retry",
              toolName: "get_order",
              output: { type: "json", value: { status: "shipped" } },
            },
          ],
        },
      ],
    });
    const getOrder = { toolName: "get_order", arguments: { order_id: 12345 } };

    it("shows the refusal and its reason beside a matched retry", () => {
      render(
        <TraceViewer
          trace={refusalThenRetry(true)}
          estimatedDurationMs={100}
          evaluateIterationEvidence
          expectedToolCalls={[getOrder]}
          actualToolCalls={[{ ...getOrder, toolCallId: "retry" }]}
          forcedViewMode="tools"
        />,
      );

      expect(screen.getByTestId("tool-call-payload-card")).toBeInTheDocument();
      const refused = screen.getByTestId("refused-tool-call");
      expect(
        within(refused).getByText("Refused by client"),
      ).toBeInTheDocument();
      fireEvent.click(within(refused).getByRole("button"));
      expect(within(refused).getByText(reason)).toBeInTheDocument();

      const retry = screen.getByTestId("tool-call-payload-card");
      fireEvent.mouseDown(within(retry).getByRole("tab", { name: "Tool result" }));
      expect(within(retry).getByTestId("tool-call-output-pane")).toHaveTextContent("shipped");
      expect(screen.getByTestId("refused-tool-calls")).toBeInTheDocument();
    });

    it("renders a legacy trace without the mark as before", () => {
      render(
        <TraceViewer
          trace={refusalThenRetry(false)}
          estimatedDurationMs={100}
          evaluateIterationEvidence
          expectedToolCalls={[getOrder]}
          actualToolCalls={[{ ...getOrder, toolCallId: "retry" }]}
          forcedViewMode="tools"
        />,
      );

      expect(screen.getByTestId("tool-call-payload-card")).toBeInTheDocument();
      expect(
        screen.queryByTestId("refused-tool-calls"),
      ).not.toBeInTheDocument();
    });
  });

  it("hides Tools tab when there are no expected or actual tool calls", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={100} />);
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    expect(
      screen.queryByTestId("trace-viewer-tools-tab"),
    ).not.toBeInTheDocument();
  });

  it("recorded spans show timeline toolbar instead of estimated-only banner", async () => {
    render(
      <TraceViewer
        trace={{
          traceVersion: 1,
          messages: simpleTextTrace.messages,
          spans: [
            {
              id: "a",
              name: "Step 1",
              category: "step",
              startMs: 0,
              endMs: 50,
            },
          ],
        }}
        estimatedDurationMs={99_999}
      />,
    );
    openTraceTab();
    expect(
      await screen.findByRole("button", { name: /Filter timeline rows: All/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Estimated total only")).not.toBeInTheDocument();
  });

  it("renders traceInsight under the toolbar when provided", async () => {
    render(
      <TraceViewer
        trace={{
          traceVersion: 1,
          messages: simpleTextTrace.messages,
          spans: [
            {
              id: "a",
              name: "Step 1",
              category: "step",
              startMs: 0,
              endMs: 50,
            },
          ],
        }}
        traceInsight={<span>Insight caption text</span>}
      />,
    );
    openTraceTab();
    expect(
      await screen.findByRole("button", { name: /Filter timeline rows: All/ }),
    ).toBeInTheDocument();
    const slot = screen.getByTestId("trace-viewer-insight-slot");
    expect(within(slot).getByText("Insight caption text")).toBeInTheDocument();
  });

  it("renders prompt-grouped waterfall rows with detail pane", async () => {
    render(<TraceViewer trace={waterfallTrace} />);
    openTraceTab();

    // Prompt rows show user message as primary label, with "Prompt N" in subtitle
    expect(
      (await screen.findAllByText(/User: "Need docs"/)).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/User: "Summarize it"/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByTestId("trace-detail-pane")).toBeInTheDocument();

    const waterfall = await getTraceWaterfallRegion();
    expect(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    ).toBeInTheDocument();
    await waitFor(() => {
      const rows = screen.getAllByTestId("trace-row");
      // Generic span name "LLM" renders as label "Agent" (not "LLM ·")
      const llmRows = rows.filter((el) => el.textContent?.includes("Agent"));
      expect(llmRows.length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.click(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    );
    const detail = screen.getByTestId("trace-detail-pane");
    expect(within(detail).queryByRole("tablist")).not.toBeInTheDocument();
    expect(within(detail).getByText("Input")).toBeInTheDocument();
    expect(within(detail).getByText("Output")).toBeInTheDocument();
  });

  it("shows the live turn runtime in the timeline detail pane", async () => {
    render(
      <TraceViewer
        trace={{
          ...waterfallTrace,
          events: [
            {
              type: "turn_start",
              turnId: "turn-1",
              promptIndex: 0,
              startedAtMs: 100,
              engine: "harness",
              harness: "claude-code",
            },
          ],
        }}
      />,
    );
    openTraceTab();

    expect(
      await screen.findByTestId("trace-turn-runtime-badge"),
    ).toHaveTextContent("Engine: Claude Code");
  });

  it("labels the prompt row of a turn an event started and opens its Event section", async () => {
    const event = {
      name: "comment.created",
      eventId: "evt_1",
      timestamp: "2026-11-27T10:00:00.000Z",
      receivedAt: Date.parse("2026-11-27T10:02:00.000Z"),
      delivery: "webhook" as const,
      origin: "simulation" as const,
      subscriptionId: "esub_1",
    };
    render(
      <TraceViewer
        trace={{
          ...waterfallTrace,
          turnEvents: [
            {
              promptIndex: 1,
              turnStartedAtMs: Date.parse("2026-11-27T10:02:40.000Z"),
              event,
            },
          ],
        }}
      />,
    );
    openTraceTab();

    const rows = await screen.findAllByTestId("trace-row");
    const eventRow = rows.find((row) =>
      row.textContent?.includes("Event: comment.created"),
    );
    expect(eventRow).toBeDefined();
    expect(
      within(eventRow!).getByTestId("trace-event-test-badge"),
    ).toHaveTextContent("Test");
    // The other turn keeps its typed prompt as its label, and has no badge.
    const typedRow = rows.find((row) =>
      row.textContent?.includes('User: "Need docs"'),
    );
    expect(typedRow).toBeDefined();
    expect(
      within(typedRow!).queryByTestId("trace-event-test-badge"),
    ).not.toBeInTheDocument();

    fireEvent.click(within(eventRow!).getByTestId("trace-row-label-button"));
    const section = within(screen.getByTestId("trace-detail-pane")).getByTestId(
      "trace-event-section",
    );
    expect(section).toHaveTextContent("comment.created");
    expect(within(section).getByTestId("trace-event-wait-received")).toHaveTextContent("+2m");
    expect(within(section).getByTestId("trace-event-wait-turn-started")).toHaveTextContent("+40.0s");
    expect(within(section).getByTestId("trace-event-total-wait")).toHaveTextContent("2m 40s");
    expect(
      within(section).getByRole("button", { name: "Copy event ID" }),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole("button", { name: "Copy subscription ID" }),
    ).toBeInTheDocument();
    expect(section).toHaveTextContent("Webhook");

    // The typed turn's detail pane has no Event section.
    fireEvent.click(within(typedRow!).getByTestId("trace-row-label-button"));
    expect(screen.queryByTestId("trace-event-section")).not.toBeInTheDocument();
  });

  it("filters the waterfall to tool rows while preserving step context", async () => {
    const user = userEvent.setup();
    render(<TraceViewer trace={waterfallTrace} />);
    openTraceTab();

    expect(await screen.findByText("Generation error")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Filter timeline rows/ }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Tool" }),
    );

    const waterfall = await getTraceWaterfallRegion();
    expect(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Generation error")).not.toBeInTheDocument();
    expect(screen.getAllByText(/User: "Need docs"/).length).toBeGreaterThan(0);
  });

  it("leaves the run after a sign-in off the timeline, and keeps it in Raw (KES-1101)", async () => {
    const resumed = (name: string, reason: string) => ({
      id: `p1-${name}`,
      parentId: "p1-step0",
      name,
      category: "tool" as const,
      startMs: 150,
      endMs: 160,
      promptIndex: 1,
      stepIndex: 0,
      status: "ok" as const,
      toolCallId: `call-${name}`,
      toolName: name,
      pause: { reason, resumed: true },
    });
    const trace = {
      ...waterfallTrace,
      spans: [
        ...waterfallTrace.spans,
        resumed("after_sign_in", "sign_in"),
        resumed("approved_call", "approval"),
      ],
    } as typeof waterfallTrace;
    render(<TraceViewer trace={trace} />);
    openTraceTab();

    const waterfall = await getTraceWaterfallRegion();
    expect(
      await within(waterfall).findByRole("button", {
        name: /Tool · approved_call/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(waterfall).queryByRole("button", { name: /Tool · after_sign_in/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(document.body.textContent).toContain("p1-after_sign_in");
  });

  describe("while a reply streams", () => {
    // The live envelope is rebuilt on every streamed token: new span objects
    // with the same ids, the open step and LLM spans ending a little later.
    const traceAtToken = (token: number) => ({
      ...waterfallTrace,
      spans: waterfallTrace.spans.map((span) =>
        span.id === "p1-step0" || span.id === "p1-llm0"
          ? { ...span, endMs: span.endMs + token * 3 }
          : { ...span },
      ),
    });

    // Resetting the timeline from an effect committed a second render after
    // every token. A fast stream stacks enough of those to trip React's
    // "Maximum update depth exceeded" (same failure as INSPECTOR-CLIENT-2HP).
    // Those effects run in every view, so this counts in the default chat
    // view. That keeps out the Radix ScrollArea around the timeline, which
    // re-attaches its ref and commits once more on every render but settles
    // in one step.
    it("commits once per token, with no follow-up state update", async () => {
      let commits = 0;
      const viewer = (token: number) => (
        <Profiler
          id="trace-viewer"
          onRender={() => {
            commits += 1;
          }}
        >
          <TraceViewer trace={traceAtToken(token)} />
        </Profiler>
      );
      const { rerender } = render(viewer(0));
      await screen.findByTestId("trace-viewer-chat");

      const committedBeforeStreaming = commits;
      for (let token = 1; token <= 50; token++) {
        rerender(viewer(token));
      }
      expect(commits - committedBeforeStreaming).toBe(50);
    });

    it("keeps the chosen filter when the trace is rebuilt with the same spans", async () => {
      const user = userEvent.setup();
      const { rerender } = render(<TraceViewer trace={traceAtToken(0)} />);
      openTraceTab();
      await user.click(
        await screen.findByRole("button", { name: /Filter timeline rows/ }),
      );
      await user.click(
        await screen.findByRole("menuitemradio", { name: "Tool" }),
      );
      expect(
        screen.getByRole("button", { name: "Filter timeline rows: Tool" }),
      ).toBeInTheDocument();

      rerender(<TraceViewer trace={traceAtToken(0)} />);
      expect(
        screen.getByRole("button", { name: "Filter timeline rows: Tool" }),
      ).toBeInTheDocument();
    });

    it("resets the filter when the spans change", async () => {
      const user = userEvent.setup();
      const { rerender } = render(<TraceViewer trace={traceAtToken(0)} />);
      openTraceTab();
      await user.click(
        await screen.findByRole("button", { name: /Filter timeline rows/ }),
      );
      await user.click(
        await screen.findByRole("menuitemradio", { name: "Tool" }),
      );

      rerender(<TraceViewer trace={traceAtToken(1)} />);
      expect(
        screen.getByRole("button", { name: "Filter timeline rows: All" }),
      ).toBeInTheDocument();
    });

    it("keeps a closed row closed while bars grow and rows are added", async () => {
      const { rerender } = render(<TraceViewer trace={traceAtToken(0)} />);
      openTraceTab();

      fireEvent.click(
        await screen.findByRole("button", { name: "Collapse Prompt 1" }),
      );
      for (let token = 1; token <= 3; token++) {
        rerender(<TraceViewer trace={traceAtToken(token)} />);
      }
      expect(
        screen.getByRole("button", { name: "Expand Prompt 1" }),
      ).toBeInTheDocument();

      // A new prompt still opens by default.
      const withNextPrompt = traceAtToken(4);
      rerender(
        <TraceViewer
          trace={{
            ...withNextPrompt,
            messages: [
              ...withNextPrompt.messages,
              { role: "user", content: "Thanks" },
            ],
            spans: [
              ...withNextPrompt.spans,
              {
                id: "p2-step0",
                name: "Step 1",
                category: "step" as const,
                startMs: 300,
                endMs: 360,
                promptIndex: 2,
                stepIndex: 0,
                status: "ok" as const,
              },
              {
                id: "p2-llm0",
                parentId: "p2-step0",
                name: "LLM",
                category: "llm" as const,
                startMs: 300,
                endMs: 360,
                promptIndex: 2,
                stepIndex: 0,
                status: "ok" as const,
              },
            ],
          }}
        />,
      );
      expect(
        screen.getByRole("button", { name: "Expand Prompt 1" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Collapse Prompt 3" }),
      ).toBeInTheDocument();
    });

    // Live preview spans carry `pv-` ids until the recorded spans replace them.
    const previewTrace = (idPrefix: string) => ({
      ...waterfallTrace,
      spans: waterfallTrace.spans.map((span) => ({
        ...span,
        id: `${idPrefix}${span.id}`,
        parentId: span.parentId ? `${idPrefix}${span.parentId}` : undefined,
      })),
    });

    it("keeps a closed row closed when the preview rows give way to the recorded ones", async () => {
      const { rerender } = render(
        <TraceViewer trace={previewTrace("pv-")} />,
      );
      openTraceTab();

      fireEvent.click(
        await screen.findByRole("button", { name: "Collapse Prompt 1" }),
      );
      rerender(<TraceViewer trace={waterfallTrace} />);
      expect(
        screen.getByRole("button", { name: "Expand Prompt 1" }),
      ).toBeInTheDocument();
    });

    it("opens every row again when another preview replaces this one", async () => {
      const { rerender } = render(
        <TraceViewer trace={previewTrace("pv-a-")} />,
      );
      openTraceTab();

      fireEvent.click(
        await screen.findByRole("button", { name: "Collapse Prompt 1" }),
      );
      rerender(<TraceViewer trace={previewTrace("pv-b-")} />);
      expect(
        screen.getByRole("button", { name: "Collapse Prompt 1" }),
      ).toBeInTheDocument();
    });
  });

  it("opens every timeline row again for a different trace", async () => {
    const { rerender } = render(<TraceViewer trace={waterfallTrace} />);
    openTraceTab();

    fireEvent.click(
      await screen.findByRole("button", { name: "Collapse Prompt 1" }),
    );
    rerender(
      <TraceViewer
        trace={{
          ...waterfallTrace,
          spans: waterfallTrace.spans.map((span) => ({
            ...span,
            id: `other-${span.id}`,
            parentId: span.parentId ? `other-${span.parentId}` : undefined,
          })),
        }}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Collapse Prompt 1" }),
    ).toBeInTheDocument();
  });

  it("does not render a reset button in the recorded trace toolbar", async () => {
    const user = userEvent.setup();
    render(<TraceViewer trace={waterfallTrace} />);
    openTraceTab();

    expect(await screen.findByText("Generation error")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /Filter timeline rows/ }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Tool" }),
    );
    expect(screen.queryByText("Generation error")).not.toBeInTheDocument();

    expect(
      screen.queryByRole("button", { name: "Reset trace view" }),
    ).not.toBeInTheDocument();
  });

  it("selects waterfall rows with arrow keys on the timeline region", async () => {
    render(<TraceViewer trace={waterfallTrace} />);
    openTraceTab();
    const region = await getTraceWaterfallRegion();
    await within(region).findByRole("button", { name: /Tool · read_docs/i });
    region.focus();

    const selectedLabel = () =>
      screen
        .getAllByTestId("trace-row")
        .find((el) => el.getAttribute("data-state") === "selected")
        ?.textContent ?? "";

    const first = selectedLabel();
    expect(first).toContain('User: "Need docs"');

    fireEvent.keyDown(region, { key: "ArrowDown" });
    expect(selectedLabel()).not.toBe(first);

    fireEvent.keyDown(region, { key: "ArrowUp" });
    expect(selectedLabel()).toBe(first);
  });

  it("reveals prompt rows at the exact user message", async () => {
    const { scrollTo } = renderInScrollHost(
      <TraceViewer trace={waterfallTrace} />,
    );
    openTraceTab();

    vi.useFakeTimers();
    installTimerBackedAnimationFrame();
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    expect(screen.getAllByTestId("message-view").length).toBeGreaterThan(0);
    const focusedUserMessage = document.querySelector(
      '[data-source-range="0-0"]',
    ) as HTMLElement | null;
    const nonTargetMessage = document.querySelector(
      '[data-source-range="1-2"]',
    ) as HTMLElement | null;

    expect(focusedUserMessage?.className).toContain("bg-primary/5");
    expect(nonTargetMessage?.className ?? "").not.toContain("bg-primary/5");

    mockElementRect(focusedUserMessage!, { top: 520, height: 40 });
    act(() => {
      vi.advanceTimersByTime(0);
    });

    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        top: 340,
        behavior: "smooth",
      }),
    );
  });

  it("calls onRevealNavigateToChat when forced view mode blocks switching to chat", async () => {
    const onRevealNavigateToChat = vi.fn();
    render(
      <TraceViewer
        trace={waterfallTrace}
        forcedViewMode="timeline"
        onRevealNavigateToChat={onRevealNavigateToChat}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    expect(onRevealNavigateToChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("trace-viewer-chat")).not.toBeInTheDocument();
  });

  it("hides transcript reveal controls when the parent shell owns chat mode", () => {
    render(<TraceViewer trace={waterfallTrace} hideTranscriptRevealControls />);

    expect(
      screen.queryByRole("button", { name: "Reveal in Chat" }),
    ).not.toBeInTheDocument();
  });

  it("reveals a selected timeline row in chat view", async () => {
    const { scrollTo } = renderInScrollHost(
      <TraceViewer trace={waterfallTrace} />,
    );
    openTraceTab();

    const waterfall = await getTraceWaterfallRegion();
    vi.useFakeTimers();
    installTimerBackedAnimationFrame();
    fireEvent.click(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    expect(screen.getAllByTestId("message-view").length).toBeGreaterThan(0);
    const focusedMessage = document.querySelector(
      '[data-source-range="1-2"]',
    ) as HTMLElement | null;
    expect(focusedMessage?.className).toContain("bg-primary/5");
    expect(focusedMessage).not.toBeNull();

    mockElementRect(focusedMessage!, { top: 520, height: 40 });
    act(() => {
      vi.advanceTimersByTime(0);
    });

    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        top: 340,
        behavior: "smooth",
      }),
    );
  });

  it("re-scrolls after resize events until chat layout settles", async () => {
    const { scrollTo } = renderInScrollHost(
      <TraceViewer trace={waterfallTrace} />,
    );
    openTraceTab();

    const waterfall = await getTraceWaterfallRegion();
    vi.useFakeTimers();
    installTimerBackedAnimationFrame();
    global.ResizeObserver =
      ControlledResizeObserver as unknown as typeof ResizeObserver;
    fireEvent.click(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    const focusedMessage = document.querySelector(
      '[data-source-range="1-2"]',
    ) as HTMLElement | null;
    expect(focusedMessage).not.toBeNull();
    mockElementRect(focusedMessage!, { top: 520, height: 40 });

    act(() => {
      vi.advanceTimersByTime(0);
    });

    expect(scrollTo).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        top: 340,
        behavior: "smooth",
      }),
    );

    const resizeObserver = ControlledResizeObserver.latest();
    expect(resizeObserver).toBeDefined();

    mockElementRect(focusedMessage!, { top: 260, height: 40 });
    act(() => {
      resizeObserver?.trigger([focusedMessage!]);
      vi.advanceTimersByTime(0);
    });

    expect(scrollTo).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        top: 80,
        behavior: "auto",
      }),
    );

    act(() => {
      vi.advanceTimersByTime(120);
    });
    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(scrollTo).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        top: 80,
        behavior: "auto",
      }),
    );

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(scrollTo).toHaveBeenCalledTimes(3);
  });

  it("top-anchors tall revealed blocks in trace chat view", async () => {
    const { scrollTo } = renderInScrollHost(
      <TraceViewer trace={waterfallTrace} />,
    );
    openTraceTab();

    const waterfall = await getTraceWaterfallRegion();
    vi.useFakeTimers();
    installTimerBackedAnimationFrame();
    fireEvent.click(
      within(waterfall).getByRole("button", { name: /Tool · read_docs/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Chat" }));

    const focusedMessage = document.querySelector(
      '[data-source-range="1-2"]',
    ) as HTMLElement | null;
    expect(focusedMessage).not.toBeNull();
    mockElementRect(focusedMessage!, { top: 520, height: 120 });

    act(() => {
      vi.advanceTimersByTime(0);
    });

    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        top: 404,
        behavior: "smooth",
      }),
    );
    expect(screen.getByTestId("transcript-focus-guide")).toBeInTheDocument();
  });

  it("legacy trace without spans shows Estimated total only", async () => {
    render(<TraceViewer trace={simpleTextTrace} estimatedDurationMs={250} />);
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    expect(
      await screen.findByText("Per-step timing was not recorded for this run."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Conversation detail is in the Chat tab/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/confirm whether a/i)).toBeInTheDocument();
  });

  it("legacy estimated timeline omits transcript hint when there are no messages", async () => {
    render(
      <TraceViewer
        trace={{ traceVersion: 1 as const, messages: [] }}
        estimatedDurationMs={40}
      />,
    );
    openTraceTab();
    expect(await screen.findByText("Estimated total only")).toBeInTheDocument();
    expect(
      screen.queryByText(/Conversation detail is in the Chat tab/i),
    ).not.toBeInTheDocument();
  });

  it("Raw tab exposes the complete JSON document and a full-payload copy action", () => {
    render(
      <TraceViewer
        trace={simpleTextTrace}
        estimatedDurationMs={100}
        evaluateIterationEvidence
      />,
    );
    fireEvent.click(screen.getByTitle("Raw JSON"));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));
    expect(screen.getByTestId("raw-payload-document")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy full payload" })).toBeInTheDocument();
    const combined = screen.getByTestId("raw-payload-document").textContent ?? "";
    expect(combined).toContain("Hello");
    expect(combined).toContain('"messages"');
    expect(combined).not.toContain('"spans"');

    const withSpans = render(
      <TraceViewer
        trace={{
          ...simpleTextTrace,
          traceVersion: 1 as const,
          spans: [
            {
              id: "s-ping",
              name: "Ping",
              category: "step" as const,
              startMs: 0,
              endMs: 1,
            },
          ],
        }}
        estimatedDurationMs={100}
        evaluateIterationEvidence
      />,
    );
    fireEvent.click(within(withSpans.container).getByTitle("Raw JSON"));
    fireEvent.mouseDown(within(withSpans.container).getByRole("tab", { name: "Full payload" }));
    expect(
      within(withSpans.container).getByTestId("raw-payload-document").textContent ?? "",
    ).toContain("spans");
  });

  it("timeline with spans but no messages still renders; Chat is empty", async () => {
    render(
      <TraceViewer
        trace={{
          traceVersion: 1,
          messages: [],
          spans: [
            {
              id: "s1",
              name: "Step 1",
              category: "step",
              startMs: 0,
              endMs: 10,
            },
          ],
        }}
      />,
    );
    openTraceTab();
    expect(
      await screen.findByRole("button", { name: /Filter timeline rows: All/ }),
    ).toBeInTheDocument();
    openChatTab();
    expect(screen.getByText("No transcript recorded")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(screen.getByTestId("trace-raw-view")).toBeInTheDocument();
  });

  it("passes prepared session messages and review policy through the real Thread", () => {
    const adaptedTrace = adaptTraceToUiMessages({ trace: widgetSnapshotTrace, toolResultDisplay: "attached-to-tool" });
    const footer = vi.fn(() => null);
    render(<TraceViewer trace={widgetSnapshotTrace} adaptedTrace={adaptedTrace}
      hostSnapshot={{ hostStyle: "claude" }} forcedViewMode="chat" hideToolbar
      frame="none" interactive={false} widgetPolicy="placeholder"
      reasoningDisplayMode="collapsible" renderAssistantTurnFooter={footer} />);
    expect(mockMessageView).toHaveBeenCalledWith(expect.objectContaining({
      message: adaptedTrace.messages.find(message => message.role === "assistant"),
      widgetPolicy: "placeholder", interactive: false,
      reasoningDisplayMode: "collapsible", renderAssistantTurnFooter: footer,
    }));
  });

  // --- Widget snapshot replay ---

  it("renders MCP App replay from stored widget snapshots", () => {
    render(<TraceViewer trace={widgetSnapshotTrace} />);
    openChatTab();

    expect(mockMessageView).toHaveBeenCalled();
    const props = mockMessageView.mock.calls[0][0];
    const overrides = props.toolRenderOverrides as Record<string, any>;
    expect(overrides["call-1"]).toBeDefined();
    expect(overrides["call-1"].cachedWidgetHtmlUrl).toBe(
      "https://storage.example.com/widget.html",
    );
    expect(overrides["call-1"].isOffline).toBe(true);
  });

  it("falls back to live widget metadata for legacy traces", () => {
    render(
      <TraceViewer
        trace={toolTrace}
        toolsMetadata={{
          create_view: {
            ui: { resourceUri: "ui://widget/create-view.html" },
          },
        }}
        toolServerMap={{ create_view: "server-1" }}
      />,
    );
    openChatTab();

    expect(mockMessageView).toHaveBeenCalled();
    const props = mockMessageView.mock.calls[0][0];
    const overrides = props.toolRenderOverrides as Record<string, any>;
    expect(overrides["call-1"]?.cachedWidgetHtmlUrl).toBeUndefined();
  });

  // --- Chat mode ---

  it("chat tab renders MessageView entries", () => {
    render(<TraceViewer trace={simpleTextTrace} evaluateIterationEvidence />);
    openChatTab();

    const messageViews = screen.getAllByTestId("message-view");
    expect(messageViews.length).toBeGreaterThanOrEqual(1);
    expect(mockMessageView).toHaveBeenCalled();

    const firstCall = mockMessageView.mock.calls[0][0];
    expect(firstCall.message).toBeDefined();
    expect(firstCall.message.parts).toBeDefined();
  });

  it("Raw defaults to Key inspector and exposes the complete Full payload tab", () => {
    render(<TraceViewer trace={simpleTextTrace} evaluateIterationEvidence />);

    fireEvent.click(screen.getByTitle("Raw JSON"));
    expect(screen.getByRole("tab", { name: "Key inspector" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("textbox", { name: "Search full payload" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));
    expect(screen.getByTestId("raw-payload-document").textContent).toContain("Hello");
  });

  it("Raw Key inspector uses a JSON excerpt without line numbers", () => {
    render(<TraceViewer trace={simpleTextTrace} evaluateIterationEvidence />);

    fireEvent.click(screen.getByTitle("Raw JSON"));

    expect(mockJsonEditor).toHaveBeenCalledWith(
      expect.objectContaining({
        height: "100%",
        viewOnly: true,
        collapsible: false,
        showLineNumbers: false,
      }),
    );
  });

  // --- Props pass-through ---

  it("uses the full read-only tool card in non-interactive traces", () => {
    render(<TraceViewer trace={simpleTextTrace} />);
    openChatTab();

    expect(mockMessageView).toHaveBeenCalledWith(
      expect.objectContaining({
        minimalMode: false,
        interactive: false,
        showInlineEdit: false,
      }),
    );
  });

  it("keeps the tool result inside the shared tool card", () => {
    render(<TraceViewer trace={toolTrace} />);
    openChatTab();

    const message = mockMessageView.mock.calls[0][0].message as {
      parts: Array<Record<string, unknown>>;
    };
    expect(message.parts).toHaveLength(1);
    expect(message.parts[0]).toMatchObject({
      type: "dynamic-tool",
      output: { ok: true },
    });
    expect(message.parts[0]).not.toHaveProperty("traceDisplayMode");
  });

  it("requests collapsed reasoning rendering in chat trace mode", () => {
    render(<TraceViewer trace={reasoningTrace} />);
    openChatTab();

    expect(mockMessageView).toHaveBeenCalledWith(
      expect.objectContaining({
        reasoningDisplayMode: "collapsed",
      }),
    );
  });

  it("forwards ModelDefinition when provided", () => {
    const model = {
      id: "gpt-4o",
      name: "GPT-4o",
      provider: "openai" as const,
    };
    render(<TraceViewer trace={simpleTextTrace} model={model} />);
    openChatTab();

    expect(mockMessageView).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          id: "gpt-4o",
          name: "GPT-4o",
          provider: "openai",
        }),
      }),
    );
  });

  it("uses fallback ModelDefinition when model prop is omitted", () => {
    render(<TraceViewer trace={simpleTextTrace} />);
    openChatTab();

    expect(mockMessageView).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          id: "unknown",
          name: "Unknown",
          provider: "custom",
        }),
      }),
    );
  });

  it("shows the GPT loading indicator when an OpenAI trace is still loading", () => {
    render(
      <TraceViewer
        trace={userOnlyTrace}
        model={{
          id: "openai/gpt-4o",
          name: "GPT-4o",
          provider: "openai",
        }}
        isLoading
      />,
    );
    openChatTab();

    expect(screen.getByTestId("loading-indicator-dot")).toBeInTheDocument();
    expect(
      screen.queryByTestId("loading-indicator-claude"),
    ).not.toBeInTheDocument();
  });

  it("shows the Claude loading indicator when an Anthropic trace is still loading", () => {
    render(
      <TraceViewer
        trace={userOnlyTrace}
        model={{
          id: "anthropic/claude-sonnet-4.5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        }}
        isLoading
      />,
    );
    openChatTab();

    expect(screen.getByTestId("loading-indicator-claude")).toBeInTheDocument();
    expect(
      screen.queryByTestId("loading-indicator-dot"),
    ).not.toBeInTheDocument();
  });

  it("hides loading indicators when the trace is not loading", () => {
    render(
      <TraceViewer
        trace={userOnlyTrace}
        model={{
          id: "openai/gpt-4o",
          name: "GPT-4o",
          provider: "openai",
        }}
        isLoading={false}
      />,
    );
    openChatTab();

    expect(
      screen.queryByTestId("loading-indicator-dot"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("loading-indicator-claude"),
    ).not.toBeInTheDocument();
  });

  // --- Widget fallback ---

  it("scrubs widget when no connected server and no snapshot widgetHtmlUrl", () => {
    const widgetToolTrace = {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-w",
              toolName: "widget_tool",
              input: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-w",
              toolName: "widget_tool",
              output: { type: "json", value: { data: "result" } },
            },
          ],
        },
      ],
    };

    render(
      <TraceViewer
        trace={widgetToolTrace}
        toolsMetadata={{
          widget_tool: { ui: { resourceUri: "ui://test/widget.html" } },
        }}
      />,
    );
    openChatTab();

    expect(mockMessageView).toHaveBeenCalled();
    const props = mockMessageView.mock.calls[0][0];
    const overrides = props.toolRenderOverrides as Record<string, any>;
    expect(overrides["call-w"]).toBeDefined();
    expect(overrides["call-w"].toolMetadata).toEqual({});
    expect(overrides["call-w"].cachedWidgetHtmlUrl).toBeUndefined();
  });

  it("uses live widget replay when connected server matches", () => {
    render(
      <TraceViewer
        trace={toolTrace}
        toolsMetadata={{
          create_view: { ui: { resourceUri: "ui://widget/create-view.html" } },
        }}
        toolServerMap={{ create_view: "server-1" }}
        connectedServerIds={["server-1"]}
      />,
    );
    openChatTab();

    expect(mockMessageView).toHaveBeenCalled();
    const props = mockMessageView.mock.calls[0][0];
    const overrides = props.toolRenderOverrides as Record<string, any>;
    expect(overrides["call-1"]).toBeUndefined();
  });

  it("does not wire action handlers when interactive={false}", () => {
    render(<TraceViewer trace={toolTrace} />);
    openChatTab();

    const lastCall = mockMessageView.mock.calls[0][0];
    expect(lastCall.interactive).toBe(false);
    expect(lastCall.minimalMode).toBe(false);
    expect(lastCall.showInlineEdit).toBe(false);
  });

  it("keeps trace chat read-only when only onFullscreenChange is provided", () => {
    render(<TraceViewer trace={toolTrace} onFullscreenChange={vi.fn()} />);
    openChatTab();

    const lastCall = mockMessageView.mock.calls[0][0];
    expect(lastCall.interactive).toBe(false);
    expect(lastCall.minimalMode).toBe(false);
    expect(lastCall.showInlineEdit).toBe(false);
  });
});

describe("TraceViewer — Replay tab gate", () => {
  const interactionStep = {
    toolCallId: "call-1",
    stepIndex: 0,
    promptIndex: 0,
    action: "left_click",
    elapsedMs: 9,
    ts: 5,
    videoOffsetMs: 2_000,
    screenshotUrl: "https://example.test/frame.png",
  };

  it("hides Replay for a run with no browser artifacts", () => {
    render(<TraceViewer trace={simpleTextTrace} />);
    expect(screen.queryByTestId("trace-viewer-browser-tab")).toBeNull();
  });

  it("shows Replay for a step-only run (no render observations, no video)", async () => {
    // The swarm shape: one already-mounted widget driven by Computer Use. The
    // old gate (observations OR video) gave this run no tab at all.
    render(
      <TraceViewer
        trace={
          {
            ...toolTrace,
            browserInteractionSteps: [interactionStep],
          } as never
        }
      />,
    );

    const tab = screen.getByTestId("trace-viewer-browser-tab");
    fireEvent.click(tab);

    // ...and the filmstrip is what it opens onto.
    expect(await screen.findByTestId("browser-step-filmstrip")).toBeTruthy();
    expect(screen.getAllByTestId("browser-filmstrip-frame")).toHaveLength(1);
    // No video ⇒ an explicit reason, not a blank player.
    expect(
      screen.getByTestId("browser-replay-video-unavailable"),
    ).toHaveTextContent("screenshots preserved");
  });

  it("shows Replay for a video-only run", () => {
    render(
      <TraceViewer
        trace={
          { ...toolTrace, videoUrl: "https://example.test/r.webm" } as never
        }
      />,
    );
    fireEvent.click(screen.getByTestId("trace-viewer-browser-tab"));
    expect(screen.getByTestId("browser-replay-video")).toBeTruthy();
  });
});

describe("TraceViewer host shell", () => {
  it("inherits ambient style and edited capabilities when no snapshot is supplied", () => {
    const caps = { extensions: { "test/outer": {} } };
    const { container } = render(
      <ScenarioHostStyleProvider value="claude">
        <ActiveHostCapsResolverProvider value={() => caps}>
          <TraceViewer trace={simpleTextTrace} />
        </ActiveHostCapsResolverProvider>
      </ScenarioHostStyleProvider>,
    );
    expect(container.querySelector(".scenario-host-shell")).toBeNull();
    for (const message of screen.getAllByTestId("message-view")) {
      expect(message).toHaveAttribute("data-host-style", "claude");
      expect(message).toHaveAttribute("data-host-caps", JSON.stringify(caps));
    }
  });

  it("shadows ambient presentation with the snapshot without replacing explicit saved capabilities", () => {
    const caps = { extensions: { "test/saved": {} } };
    const { container } = render(
      <ScenarioHostStyleProvider value="claude">
        <TraceViewer
          trace={simpleTextTrace}
          hostSnapshot={{ hostStyle: "chatgpt" }}
          activeHost={{ clientCapabilities: caps } as HostConfigDtoV2}
        />
      </ScenarioHostStyleProvider>,
    );
    const shell = container.querySelector(".scenario-host-shell")!;
    expect(shell).toHaveAttribute("data-host-style", "chatgpt");
    expect(shell).not.toHaveClass("overflow-hidden");
    for (const message of screen.getAllByTestId("message-view")) {
      expect(message).toHaveAttribute("data-host-style", "chatgpt");
      expect(message).toHaveAttribute("data-host-caps", JSON.stringify(caps));
    }
  });

  it("keeps the explicit shell in the flex chain for a bounded live pane", () => {
    const { container } = render(
      <TraceViewer
        trace={simpleTextTrace}
        hostSnapshot={{ hostStyle: "claude" }}
        fillContent
      />,
    );
    expect(container.querySelector(".scenario-host-shell")).toHaveClass(
      "flex",
      "min-h-0",
      "flex-1",
      "flex-col",
    );
  });
});

it.each(["array", "json"])(
  "derives Raw from persisted %s requests and expands inherited fields",
  async (format) => {
    const entries = [
      {
        turnId: "turn",
        promptIndex: 0,
        stepIndex: 0,
        payload: {
          system: "historic system",
          tools: {
            search: { name: "search", inputSchema: { $ref: "#/schema" } },
          },
          messages: [],
        },
      },
      {
        turnId: "turn",
        promptIndex: 0,
        stepIndex: 1,
        payload: { messages: [{ role: "user", content: "step two" }] },
        inherits: { system: true, tools: true },
      },
    ];
    const trace = {
      messages: [],
      ...(format === "json"
        ? { requestPayloadsJson: JSON.stringify(entries) }
        : { requestPayloads: entries }),
    };
    render(<TraceViewer trace={trace as any} forcedViewMode="raw" evaluateIterationEvidence />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Full payload" }));
    await waitFor(() =>
      expect(screen.getByTestId("raw-payload-document").textContent).toContain(
        "historic system",
      ),
    );
    expect(screen.getByTestId("raw-payload-document").textContent).toContain("step two");
  },
);
