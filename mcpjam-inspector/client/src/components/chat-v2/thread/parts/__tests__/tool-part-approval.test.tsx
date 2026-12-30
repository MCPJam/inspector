import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  render as renderBare,
  screen,
  waitFor,
  type RenderOptions,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { TRANSCRIPT_TOOL_VIEWS, withDevtools } from "@/test/devtools";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import userEvent from "@testing-library/user-event";
import { ToolPart } from "../tool-part";
import { hydrateTurnTraceSpans } from "@/components/evals/turn-trace-spans";
import { appApprovalSummary } from "@/components/evals/swarm-approval-notes";
import {
  adaptTraceToUiMessages,
  type TraceEnvelope,
} from "@/components/evals/trace-viewer-adapter";
import { refusedCallResult, SYNTHETIC_SESSION_APPROVAL_DENIAL } from "@/shared/tool-approval";
import { liveSessionTrace, reduceSwarmStreamEvent } from "@/components/swarms/use-journey-run-stream";
import {
  CHAT_AUTH_RECOVERY_MESSAGE,
  recordChatAuthRecoveryFailure,
} from "@/lib/chat-auth-recovery";
vi.mock("@/lib/sentry-message", () => ({ captureSentryMessage: vi.fn() }));
// The Playground's tool cards, whose expanded body is a debug tool.
const PlaygroundTools = withDevtools(
  createPlaygroundTools("playground", TRANSCRIPT_TOOL_VIEWS),
);
const render = (ui: ReactElement, options?: RenderOptions) =>
  renderBare(ui, { wrapper: PlaygroundTools, ...options });
import { useForwardedWidgetCalls } from "../../use-forwarded-widget-calls";
import { authFetch } from "@/lib/session-token";
import { InspectorPageServices } from "@/test/inspector-page-services";

vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));

vi.mock("lucide-react", () => {
  const s = (props: any) => <div {...props} />;
  return {
    BookOpen: s,
    CircleAlert: s,
    FileText: s,
    List: s,
    Search: s,
    Wrench: s,
    Box: s,
    Check: s,
    ChevronDown: s,
    Database: s,
    Loader2: s,
    Maximize2: s,
    MessageCircle: s,
    Pencil: s,
    PictureInPicture2: s,
    Play: s,
    RotateCcw: s,
    Shield: s,
    ShieldCheck: s,
    ShieldX: s,
    Terminal: s,
    X: s,
  };
});

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: any) => selector({ themeMode: "light" }),
}));

vi.mock("@/stores/widget-debug-store", () => ({
  useWidgetDebugStore: (selector: any) =>
    selector({
      widgets: new Map(),
    }),
}));

// `importOriginal` rather than a bare factory: this module re-exports the
// package's graph-free `@mcpjam/chat-ui/thread-helpers` subpath, and the parts
// this file does not care about (notably `readTraceDisplayText`, which decides
// whether a readable tool result is shown at all) have to behave like the real
// thing rather than be re-stubbed in every test file that shadows one helper.
vi.mock("../../thread-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../thread-helpers")>()),
  getToolNameFromType: () => "test-tool",
  getToolStateMeta: () => ({
    Icon: (props: any) => <div data-testid="status-icon" {...props} />,
    className: "",
    label: "Denied",
  }),
  safeStringify: (v: any) => JSON.stringify(v),
  isDynamicTool: () => false,
}));

vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => ({
  UIType: { MCP_APPS: "mcp-apps", OPENAI_SDK: "openai-apps" },
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: ({ children }: any) => <span>{children}</span>,
}));

vi.mock("@mcpjam/design-system/badge", () => ({
  Badge: ({ children, ...props }: any) => <span {...props}>{children}</span>,
}));

vi.mock("../../sandbox-debug-panel", () => ({
  SandboxDebugPanel: () => null,
}));

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: any) => (
    <pre data-testid="json-editor">{JSON.stringify(value)}</pre>
  ),
}));

vi.mock("../text-part", () => ({
  TextPart: ({ text }: { text: string }) => (
    <div data-testid="text-part">{text}</div>
  ),
}));

const basePart = {
  type: "tool-invocation" as const,
  toolName: "test-tool",
  toolCallId: "call-1",
  state: "output-available",
  input: {},
  output: {},
};

const getHeaderButton = () =>
  screen
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-expanded") !== null);

describe("ToolPart approval expansion", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.location.hash = "";
  });

  it.each([
    ["Stopped by user.", "Stopped", "Denied"],
    [undefined, "Denied", "Stopped"],
  ])("labels a closed approval with reason %s as %s", (reason, label, absent) => {
    render(<ToolPart
      part={{
        ...basePart,
        type: "tool-test",
        state: "output-denied",
        approval: { id: "approval", approved: false, reason },
      }}
    />);

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByText(absent)).not.toBeInTheDocument();
  });

  it.each([
    [undefined, true],
    ["Stopped by user.", false],
  ])("keeps the approval card after a denial with reason %s: %s", (reason, kept) => {
    const { container } = render(<ToolPart
      part={{
        ...basePart,
        type: "tool-test",
        state: "output-denied",
        approval: { id: "approval", approved: false, reason },
      }}
    />);

    expect(!!container.querySelector('[data-slot="tool-approval"]')).toBe(kept);
  });

  it("keeps a denied card when the denial settles as approval-responded", () => {
    const { container } = render(<ToolPart
      part={{
        ...basePart,
        type: "tool-test",
        state: "approval-responded",
        approval: { id: "approval", approved: false },
      }}
    />);

    expect(container.querySelector('[data-slot="tool-approval"]')).not.toBeNull();
    expect(screen.getByText("Denied")).toBeInTheDocument();
  });

  it.each([
    { clientRefused: true, label: "Refused by client", absent: "Error" },
    { clientRefused: undefined, label: "Error", absent: "Refused by client" },
  ])("renders $label above the recorded reason", async ({ clientRefused, label, absent }) => {
    const part = {
      ...basePart,
      type: "tool-test" as const,
      state: "output-error" as const,
      errorText: "Approval unavailable.",
      clientRefused,
    };
    render(<ToolPart part={part} />);

    await userEvent.click(getHeaderButton()!);

    const reason = screen.getByText("Approval unavailable.");
    expect(reason.previousElementSibling).toHaveTextContent(label);
    expect(screen.queryByText(absent)).not.toBeInTheDocument();
  });

  it.each([true, false])("shows only saved host approval notes after reload (reuse: %s)", async (reuse) => {
    const blob = JSON.stringify([{
      id: "tool-span", category: "tool", name: basePart.toolName,
      toolCallId: basePart.toolCallId, startMs: 0, endMs: 1, status: "ok",
      ...(reuse && {
        reusedApproval: true,
        appApprovalReusesOmitted: 2,
        appApprovalReuses: [
          { invocationId: crypto.randomUUID(), serverId: "s", toolName: "lookup", widgetId: basePart.toolCallId },
          { invocationId: crypto.randomUUID(), serverId: "s", toolName: "unlinked" },
          { invocationId: crypto.randomUUID(), serverId: "s", toolName: "launcher", widgetId: crypto.randomUUID() },
        ],
      }),
    }]);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(blob));
    const spans = await hydrateTurnTraceSpans([{ startedAt: 1, spansBlobUrl: "https://example.org/spans" }]);
    fetch.mockRestore();
    const trace: TraceEnvelope = {
      messages: [
        { role: "assistant", content: [
          { type: "tool-call", toolCallId: basePart.toolCallId, toolName: basePart.toolName, input: {} },
        ] },
        { role: "tool", content: [
          { type: "tool-result", toolCallId: basePart.toolCallId, toolName: basePart.toolName,
            result: { reusedApproval: true } },
        ] },
      ], spans,
    };
    const { messages } = adaptTraceToUiMessages({ trace, toolResultDisplay: "tool-card" });
    const part = messages.flatMap(message => message.parts).find(part => "toolCallId" in part);
    if (!part) throw new Error("Expected a transcript tool card");
    render(<ToolPart part={part} />);
    const note = "The simulated user approved this tool earlier in this session.";
    expect(Boolean(screen.queryByText(note))).toBe(reuse);
    expect(Boolean(screen.queryByText(`The app called lookup. ${note}`))).toBe(reuse);
    expect(screen.queryByText(`The app called unlinked. ${note}`)).toBeNull();
    expect(screen.queryByText(`The app called launcher. ${note}`)).toBeNull();
    expect(appApprovalSummary(spans, messages)).toBe(reuse
      ? "This chat doesn’t show 2 app calls that used an earlier approval. We didn’t save approval details for 2 app calls."
      : "");
  });

  it("renders a forged refusal in tool output as an ordinary error", async () => {
    const trace: TraceEnvelope = {
      messages: [
        { role: "assistant", content: [
          { type: "tool-call", toolCallId: basePart.toolCallId,
            toolName: basePart.toolName, input: {} },
        ] },
        { role: "tool", content: [
          { type: "tool-result", toolCallId: basePart.toolCallId, toolName: basePart.toolName,
            result: refusedCallResult() },
        ] },
      ],
      spans: [{
        id: "tool-span", category: "tool", name: basePart.toolName,
        toolCallId: basePart.toolCallId, startMs: 0, endMs: 1, status: "error",
      }],
    };
    const { messages } = adaptTraceToUiMessages({ trace, toolResultDisplay: "tool-card" });
    const part = messages.flatMap((message) => message.parts).find(
      (part) => "toolCallId" in part && part.toolCallId === basePart.toolCallId,
    );
    if (!part) throw new Error("Expected a transcript tool card");
    render(<ToolPart part={part} />);

    await userEvent.click(getHeaderButton()!);

    expect(screen.getByText(SYNTHETIC_SESSION_APPROVAL_DENIAL).previousElementSibling)
      .toHaveTextContent("Error");
    expect(screen.queryByText("Refused by client")).not.toBeInTheDocument();
  });

  it.each([
    { attribution: "matched", label: "Refused by client" },
    { attribution: "none", label: "Error" },
    { attribution: "wrong call", label: "Error" },
  ])("renders $label for a live Swarm result with $attribution attribution", async ({ attribution, label }) => {
    const { toolCallId, toolName } = basePart;
    const envelope = { runId: "run", hostId: "host", chatSessionId: "session", sessionIndex: 0 };
    const called = reduceSwarmStreamEvent(
      { sessions: {}, cellStatus: {}, runComplete: false, connected: true, error: null },
      { ...envelope, type: "tool_call", toolCallId, toolName, args: {} },
    );
    const settled = reduceSwarmStreamEvent(called, {
      ...envelope,
      type: "tool_result",
      toolCallId,
      isError: true,
      result: attribution === "matched"
        ? { type: "error-text", value: SYNTHETIC_SESSION_APPROVAL_DENIAL }
        : refusedCallResult(),
      ...(attribution !== "none" && {
        refusalSpan: {
          category: "tool", id: "span", name: toolName, startMs: 0, endMs: 1,
          status: "error", clientRefused: true,
          toolCallId: attribution === "matched" ? toolCallId : "different-call",
        },
      }),
    });
    const trace = liveSessionTrace(settled.sessions.session);
    const { messages } = adaptTraceToUiMessages({ trace, toolResultDisplay: "tool-card" });
    const part = messages.flatMap((message) => message.parts).find(
      (part) => "toolCallId" in part && part.toolCallId === toolCallId,
    );
    if (!part) throw new Error("Expected a live transcript tool card");
    render(<ToolPart part={part} />);

    await userEvent.click(getHeaderButton()!);

    expect(screen.getByText(SYNTHETIC_SESSION_APPROVAL_DENIAL).previousElementSibling)
      .toHaveTextContent(label);
    expect(screen.queryByText(label === "Error" ? "Refused by client" : "Error")).not.toBeInTheDocument();
  });

  it("announces Stop in the same status region when a pending approval closes", () => {
    const { rerender } = render(
      <ToolPart
        part={{ ...basePart, type: "tool-test", state: "approval-requested", approval: { id: "approval" } }}
        approvalId="approval"
      />,
    );
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    rerender(
      <ToolPart part={{
        ...basePart,
        type: "tool-test",
        state: "output-denied",
        approval: { id: "approval", approved: false, reason: "Stopped by user." },
      }} />,
    );

    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Tool approval stopped");
  });

  it("shows a local error for a failed recovery instead of a loading tool", async () => {
    recordChatAuthRecoveryFailure("resume_failed", {
      toolCallId: basePart.toolCallId,
      continuationId: "cont-ui",
    });
    render(
      <ToolPart
        part={
          { ...basePart, state: "input-available", output: undefined } as any
        }
        uiType="mcp-apps"
      />,
    );
    const header = getHeaderButton();
    if (header?.getAttribute("aria-expanded") === "false")
      await userEvent.click(header);
    expect(screen.getByText(CHAT_AUTH_RECOVERY_MESSAGE)).toBeInTheDocument();
  });

  it("asks again for a widget continuation after its initial approval", async () => {
    const user = userEvent.setup();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const event = (value: object) =>
      new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/approval")) {
        const answer = JSON.parse(String(init?.body));
        if (answer.id === "second") {
          stream.enqueue(event({ type: "error", error: "denied" }));
          stream.close();
        }
        return new Response("{}");
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
            stream.enqueue(event({ type: "approval", id: "first" }));
          },
        }),
      );
    });
    let api!: ReturnType<typeof useForwardedWidgetCalls>;
    function Harness() {
      api = useForwardedWidgetCalls("chat", true, "parent");
      return <>{api.approvals}</>;
    }
    render(<Harness />, { wrapper: InspectorPageServices });
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = api
        .call(
          {
            owner: {
              kind: "chat",
              userId: "user",
              serverId: "server",
              harnessSessionId: "lane",
            },
            parentExecutionId: "parent",
          },
          "change",
          {},
        )
        .catch((error: Error) => error.message);
    });
    await user.click(await screen.findByRole("button", { name: /^approve$/i }));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    act(() => {
      stream.enqueue(event({ type: "approval", id: "second" }));
    });
    expect(
      await screen.findByRole("button", { name: /^approve$/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^deny$/i }));
    await expect(outcome).resolves.toBe("denied");
    expect(
      vi
        .mocked(authFetch)
        .mock.calls.filter(([url]) => String(url).endsWith("/approval"))
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([
      { id: "first", approved: true },
      { id: "second", approved: false },
    ]);
    await waitFor(() =>
      expect(screen.queryByText("Approved")).not.toBeInTheDocument(),
    );
  });

  it("renders the approval pill when approval is requested", async () => {
    const { rerender } = render(
      <ToolPart part={basePart as any} uiType="mcp-apps" />
    );

    expect(getHeaderButton()).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("button", { name: /^approve$/i })
    ).not.toBeInTheDocument();

    rerender(
      <ToolPart
        part={{ ...basePart, state: "approval-requested" } as any}
        uiType="mcp-apps"
        approvalId="approval-1"
      />
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /^approve$/i })
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /^deny$/i })).toBeInTheDocument();
  });

  it("returns to a collapsed card after approval resolves", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ToolPart
        part={{ ...basePart, state: "approval-requested" } as any}
        uiType="mcp-apps"
        approvalId="approval-1"
      />
    );

    const approveButton = await screen.findByRole("button", {
      name: /^approve$/i,
    });
    await user.click(approveButton);

    rerender(<ToolPart part={basePart as any} uiType="mcp-apps" />);

    await waitFor(() => {
      expect(getHeaderButton()).toHaveAttribute("aria-expanded", "false");
    });
    expect(
      screen.queryByRole("button", { name: /^approve$/i })
    ).not.toBeInTheDocument();
  });

  it("asks again when the chat refuses the approval", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn().mockResolvedValue(false);
    render(
      <ToolPart
        part={{ ...basePart, state: "approval-requested" } as any}
        uiType="mcp-apps"
        approvalId="approval-1"
        onApprove={onApprove}
      />
    );

    await user.click(await screen.findByRole("button", { name: /^approve$/i }));

    expect(onApprove).toHaveBeenCalledWith("approval-1");
    expect(
      await screen.findByRole("button", { name: /^approve$/i })
    ).toBeInTheDocument();
    expect(screen.queryByText("Approved")).not.toBeInTheDocument();
  });

  it("keeps Approved once the chat takes the approval", async () => {
    const user = userEvent.setup();
    render(
      <ToolPart
        part={{ ...basePart, state: "approval-requested" } as any}
        uiType="mcp-apps"
        approvalId="approval-1"
        onApprove={vi.fn().mockResolvedValue(true)}
      />
    );

    await user.click(await screen.findByRole("button", { name: /^approve$/i }));

    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^approve$/i })
    ).not.toBeInTheDocument();
  });

  it("shows why an approved call did not run, instead of a bare denial", async () => {
    // An approval the server refuses after the user approved — it expired, or
    // it was already used — arrives as an error with the reason (MJ-008).
    const user = userEvent.setup();
    const reason =
      "Not run: this approval expired before it was used, so nothing was run.";
    render(
      <ToolPart
        part={
          {
            ...basePart,
            state: "output-error",
            output: undefined,
            errorText: reason,
            approval: { id: "approval-1", approved: true },
          } as any
        }
        uiType="mcp-apps"
      />,
    );

    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    await user.click(getHeaderButton()!);
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  it("shows an Edit control when inline edit is allowed", () => {
    render(<ToolPart part={basePart as any} uiType="mcp-apps" allowInlineEdit />);

    expect(
      screen.getByRole("button", { name: /edit input and output/i }),
    ).toBeInTheDocument();
  });

  it("toggles edit mode via onToggleEdit when the Edit control is clicked", async () => {
    const user = userEvent.setup();
    const onToggleEdit = vi.fn();

    render(
      <ToolPart
        part={basePart as any}
        uiType="mcp-apps"
        allowInlineEdit
        onToggleEdit={onToggleEdit}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /edit input and output/i }),
    );

    expect(onToggleEdit).toHaveBeenCalledTimes(1);
  });

  it("keeps attached readable output collapsed until the header is clicked", async () => {
    const user = userEvent.setup();

    render(
      <ToolPart
        part={
          {
            ...basePart,
            traceDisplayText: "# Excalidraw Element Format",
            traceDisplayMode: "markdown",
          } as any
        }
        uiType="mcp-apps"
      />
    );

    expect(screen.queryByTestId("text-part")).not.toBeInTheDocument();
    expect(getHeaderButton()).toHaveAttribute("aria-expanded", "false");

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(getHeaderButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("text-part")).toHaveTextContent(
      "# Excalidraw Element Format"
    );

    if (headerButton) {
      await user.click(headerButton);
    }

    expect(getHeaderButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("text-part")).not.toBeInTheDocument();
  });

  it("renders MCP image tool results inline by default", async () => {
    const user = userEvent.setup();
    const output = {
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output,
          } as any
        }
        uiType="mcp-apps"
      />
    );

    const image = await screen.findByRole("img", {
      name: "Tool result image 1",
    });
    expect(image).toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");
    expect(
      screen.queryByRole("radio", { name: "Images" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Raw" })
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("json-editor")).not.toBeInTheDocument();

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(screen.getByTestId("json-editor")).toHaveTextContent(
      JSON.stringify(output)
    );
  });

  it("renders MCP image tool results in the expanded panel when configured", async () => {
    const user = userEvent.setup();
    const output = {
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output,
          } as any
        }
        uiType="mcp-apps"
        mcpToolResultImageRendering={{ placement: "collapsed" }}
      />
    );

    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    const image = await screen.findByRole("img", {
      name: "Tool result image 1",
    });
    expect(image).toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");
    expect(screen.queryByTestId("json-editor")).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Raw" }));

    expect(screen.getByTestId("json-editor")).toHaveTextContent(
      JSON.stringify(output)
    );
  });

  it("renders raw embedded MCP image resources in the expanded panel even when part output is absent", async () => {
    const user = userEvent.setup();
    const rawEmbeddedResult = {
      content: [
        {
          type: "resource",
          resource: {
            uri: "example://embedded-image.png",
            blob: "aGVsbG8=",
            mimeType: "image/png",
          },
        },
      ],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output: undefined,
          } as any
        }
        rawOutput={rawEmbeddedResult}
        uiType="mcp-apps"
        mcpToolResultImageRendering={{ placement: "collapsed" }}
      />
    );

    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    const image = await screen.findByRole("img", {
      name: "Tool result image 1",
    });
    expect(image).toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");

    await user.click(screen.getByRole("radio", { name: "Raw" }));

    expect(screen.getByTestId("json-editor")).toHaveTextContent(
      JSON.stringify(rawEmbeddedResult)
    );
  });

  it("keeps MCP image tool results raw when rendering is disabled", async () => {
    const user = userEvent.setup();
    const output = {
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output,
          } as any
        }
        uiType="mcp-apps"
        mcpToolResultImageRendering={{ placement: "none" }}
      />
    );

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Images" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Raw" })
    ).not.toBeInTheDocument();

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(screen.getByTestId("json-editor")).toHaveTextContent(
      JSON.stringify(output)
    );
  });

  it("does not render generic media when the raw MCP source shape is disabled", async () => {
    const modelOutput = {
      type: "content",
      value: [{ type: "media", data: "aGVsbG8=", mediaType: "image/png" }],
    };
    const rawEmbeddedResult = {
      content: [
        {
          type: "resource",
          resource: {
            uri: "example://embedded-image.png",
            blob: "aGVsbG8=",
            mimeType: "image/png",
          },
        },
      ],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output: modelOutput,
          } as any
        }
        rawOutput={rawEmbeddedResult}
        uiType="mcp-apps"
        mcpToolResultImageRendering={{
          placement: "inline",
          directContent: { image: true },
          embeddedResources: { blob: { image: false } },
          linkedResources: { blob: { image: true } },
        }}
      />
    );

    await waitFor(() => {
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });
  });

  it("does not render model-visible media without a raw MCP source shape", async () => {
    const modelOutput = {
      type: "content",
      value: [{ type: "media", data: "aGVsbG8=", mediaType: "image/png" }],
    };

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: undefined,
            output: modelOutput,
          } as any
        }
        uiType="mcp-apps"
        mcpToolResultImageRendering={{
          placement: "inline",
          directContent: { image: true },
          embeddedResources: { blob: { image: true } },
          linkedResources: { blob: { image: true } },
        }}
      />
    );

    await waitFor(() => {
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });
  });

  it("reuses attached readable output instead of rendering a duplicate result json block", async () => {
    const user = userEvent.setup();

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: { prompt: "read me" },
            output: { type: "json", value: { ignored: true } },
            traceDisplayText: "Readable output",
            traceDisplayMode: "markdown",
          } as any
        }
        uiType="mcp-apps"
      />
    );

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(screen.getByTestId("text-part")).toHaveTextContent(
      "Readable output"
    );
    expect(screen.getAllByTestId("json-editor")).toHaveLength(1);
  });

  it("falls back to the raw result when it cannot read the display mode", async () => {
    // The gate now lives in `readTraceDisplayText`, shared with the package's
    // own tool card, so an unrecognised mode drops back to the payload on both
    // surfaces instead of one of them rendering an unknown format as markdown.
    const user = userEvent.setup();

    render(
      <ToolPart
        part={
          {
            ...basePart,
            input: { prompt: "read me" },
            output: { type: "json", value: { ignored: true } },
            traceDisplayText: "Readable output",
            traceDisplayMode: "some-future-mode",
          } as any
        }
        uiType="mcp-apps"
      />
    );

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(screen.queryByTestId("text-part")).not.toBeInTheDocument();
    // Input and result, rather than the single input editor the readable
    // branch leaves behind.
    expect(screen.getAllByTestId("json-editor")).toHaveLength(2);
  });

  it("does not expand attached readable output in minimal mode", async () => {
    const user = userEvent.setup();

    render(
      <ToolPart
        part={
          {
            ...basePart,
            traceDisplayText: "Readable output",
            traceDisplayMode: "markdown",
          } as any
        }
        uiType="mcp-apps"
        minimalMode
      />
    );

    const headerButton = getHeaderButton();
    expect(headerButton).toBeTruthy();
    if (headerButton) {
      await user.click(headerButton);
    }

    expect(getHeaderButton()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("text-part")).not.toBeInTheDocument();
  });
});
