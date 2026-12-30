/**
 * What a user actually sees when Ask MCPJam refuses.
 *
 * The agent is free, so its refusals are about MCPJam's budget and not the
 * reader's credits. Two things must hold at once: the thread prints one plain
 * sentence rather than the JSON body (which reads as a crash), and nothing
 * opens the out-of-credits dialog, which would offer to sell credits that
 * cannot clear the refusal.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { notifyMCPJamLimitError } from "@/lib/mcpjam-limit";

const sessionState = vi.hoisted(() => ({
  error: undefined as Error | undefined,
  autoResumeNotice: null as string | null,
  editRejectedMessage: vi.fn(() => "Debug this failure"),
  retry: vi.fn(),
  submit: vi.fn(),
  onNewChat: vi.fn(),
  messages: [] as UIMessage[],
}));

vi.mock("@/hooks/use-mcpjam-agent-session", () => ({
  useMcpjamAgentSession: () => ({
    get messages() {
      return sessionState.messages;
    },
    get error() {
      return sessionState.error;
    },
    get autoResumeNotice() {
      return sessionState.autoResumeNotice;
    },
    status: "ready",
    model: { id: "agent-model", provider: "mcpjam" },
    hydrating: false,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    requireToolApproval: false,
    setRequireToolApproval: vi.fn(),
    handleToolApprovalResponse: vi.fn(),
    chatSessionId: "agent-refusal-session",
    editRejectedMessage: sessionState.editRejectedMessage,
    retry: sessionState.retry,
    submit: sessionState.submit,
  }),
}));

// The transcript isn't under test, and its tool parts need app state. Its
// follow-up callback is kept so a test can send as a widget would.
const transcript = vi.hoisted(() => ({
  sendFollowUpMessage: undefined as ((text: string) => void) | undefined,
  showToolDetails: undefined as boolean | undefined,
}));
vi.mock("@/components/chat-v2/thread", () => ({
  Thread: (props: {
    sendFollowUpMessage: (text: string) => void;
    showToolDetails?: boolean;
  }) => {
    transcript.sendFollowUpMessage = props.sendFollowUpMessage;
    transcript.showToolDetails = props.showToolDetails;
    return null;
  },
}));
vi.mock("@/lib/mcpjam-agent/eval-workspace", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/mcpjam-agent/eval-workspace")
  >()),
  isEvalContextReady: () => true,
}));

import { McpjamAgentThread } from "../McpjamAgentThread";
import { McpjamAgentHero } from "../McpjamAgentHero";
import {
  keepDraftForNewChat,
  takeKeptDraft,
} from "@/lib/mcpjam-agent/pending-prompt";
import { useDescribeFlow } from "@/lib/mcpjam-agent/describe-flow";
import { useEvalAgentScopes } from "@/lib/mcpjam-agent/eval-scope";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";

// Tools ran after the refused turn, so the chat can't send anything more.
const blockedChat: UIMessage[] = [
  {
    id: "request",
    role: "user",
    parts: [{ type: "text", text: "Create a server" }],
  },
  {
    id: "tool-reply",
    role: "assistant",
    parts: [
      {
        type: "tool-ui_create_server",
        toolCallId: "create-server",
        state: "output-available",
        input: {},
        output: { serverId: "created-server" },
      },
    ],
  },
];

function renderWithError(body: unknown) {
  sessionState.error = new Error(JSON.stringify(body));
  renderThread();
}

function renderThread() {
  render(
    <PreferencesStoreProvider themeMode="dark" themePreset="default">
      <McpjamAgentThread
        sessionId="agent-refusal-session"
        projectId="project-1"
        organizationId="org-1"
        surface="test"
        onNewChat={sessionState.onNewChat}
      />
    </PreferencesStoreProvider>,
  );
}

describe("McpjamAgentThread refusal copy", () => {
  beforeEach(() => {
    useMCPJamLimitDialogStore.setState({ isOpen: false });
    sessionState.error = undefined;
    sessionState.autoResumeNotice = null;
    sessionState.editRejectedMessage.mockClear();
    sessionState.retry.mockClear();
    sessionState.submit.mockClear();
    sessionState.onNewChat.mockClear();
    sessionState.messages = [];
    transcript.sendFollowUpMessage = undefined;
    useEvalAgentScopes.setState({ scopes: {} });
    useDescribeFlow.setState({ sessions: {} });
    takeKeptDraft();
  });

  it.each(["fetch failed", "Failed to fetch", "network error", "Load failed"])(
    "offers Retry instead of %s",
    (raw) => {
      sessionState.error = new TypeError(raw);
      renderThread();
      expect(screen.getByText("Couldn't reach Ask MCPJam")).toBeTruthy();
      expect(
        screen.getByText("Check your connection and try again."),
      ).toBeTruthy();
      expect(screen.queryByText(raw)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show details" }));
      expect(screen.getByText(raw)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(sessionState.retry).toHaveBeenCalledOnce();
    },
  );

  it("offers no Retry once tools ran, so they don't run twice", () => {
    sessionState.messages = blockedChat;
    sessionState.error = new TypeError("network error");
    renderThread();
    expect(screen.getByText("Couldn't finish the reply")).toBeTruthy();
    expect(
      screen.getByText(
        "Check your connection, then send a message to continue.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("asks the transcript to keep each tool call's input and output", () => {
    sessionState.messages = blockedChat;
    renderThread();
    expect(transcript.showToolDetails).toBe(true);
  });

  it("offers no Retry for a server error", () => {
    renderWithError({ code: "INTERNAL_ERROR", message: "Boom" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("shows one plain line for a spent budget, not the raw body", () => {
    const body = {
      ok: false,
      code: "platform_capacity",
      error: "MCPJam's daily budget for this feature is used up.",
      canTopUp: false,
    };
    renderWithError(body);
    expect(
      screen.getByText(
        "Ask MCPJam has reached today's limit. It resets at 00:00 UTC.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(JSON.stringify(body))).toBeNull();
  });

  it("explains oversized input and restores the rejected prompt for editing", () => {
    // The refused paste holds most of the estimate: dropping it leaves about
    // 27,000 of 37,002 tokens, well under the 32,000 limit.
    sessionState.messages = [
      {
        id: "rejected",
        role: "user",
        parts: [{ type: "text", text: "x".repeat(30000) }],
      },
    ];
    const body = {
      code: "guest_input_too_large",
      estimatedInputTokens: 37002,
      limit: 32000,
    };
    renderWithError(body);
    expect(
      screen.getByText(
        "This conversation is too large to send. Shorten your message or start a new chat.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(JSON.stringify(body))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    expect(sessionState.editRejectedMessage).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox")).toHaveValue("Debug this failure");
    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  it("keeps the text and offers a new chat once tools ran before the refusal", () => {
    sessionState.messages = blockedChat;
    renderWithError({ code: "guest_input_too_large" });
    expect(
      screen.getByText(
        "This conversation is too large to continue. Start a new chat to keep going.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit message" })).toBeNull();
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "What already happened?" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(sessionState.submit).not.toHaveBeenCalled();
    expect(composer).toHaveValue("What already happened?");
    fireEvent.click(screen.getByRole("button", { name: "Start new chat" }));
    expect(sessionState.onNewChat).toHaveBeenCalledOnce();
    // The next chat's composer picks the kept text up.
    expect(takeKeptDraft()).toBe("What already happened?");
  });

  it("leaves the typed text alone when a widget sends in a blocked chat", () => {
    sessionState.messages = blockedChat;
    renderWithError({ code: "guest_input_too_large" });
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "My own question" } });
    const send = transcript.sendFollowUpMessage;
    expect(send).toBeTypeOf("function");
    act(() => send?.("Widget follow-up"));
    expect(sessionState.submit).not.toHaveBeenCalled();
    expect(composer).toHaveValue("My own question");
  });

  it("disables Continue on a paused eval chat that is too large to send", () => {
    useEvalAgentScopes.setState({
      scopes: {
        "agent-refusal-session": {
          kind: "evals",
          version: 1,
          id: "scope",
          projectId: "project-1",
          suiteId: "suite-1",
          suiteName: "Support",
        },
      },
    });
    useDescribeFlow.setState({
      sessions: {
        "agent-refusal-session": {
          phase: "describing",
          questionUsed: false,
          needsResume: true,
        },
      },
    });
    sessionState.messages = blockedChat;
    renderWithError({ code: "guest_input_too_large" });
    expect(
      screen.getByRole("button", { name: "Continue", exact: true }),
    ).toBeDisabled();
  });

  it("opens a new composer with the text kept from a chat that was too large", () => {
    keepDraftForNewChat("Carried over");
    render(
      <PreferencesStoreProvider themeMode="dark" themePreset="default">
        <McpjamAgentHero surface="test" onSessionStart={vi.fn()} />
      </PreferencesStoreProvider>,
    );
    expect(screen.getByRole("textbox")).toHaveValue("Carried over");
    expect(takeKeptDraft()).toBe("");
  });

  it("opens with the text kept from a chat that was too large", () => {
    keepDraftForNewChat("Carried over");
    renderThread();
    expect(screen.getByRole("textbox")).toHaveValue("Carried over");
    expect(takeKeptDraft()).toBe("");
  });

  it("still sends a replacement when no tool ran before the refusal", () => {
    sessionState.messages = [{ id: "rejected", role: "user", parts: [] }];
    renderWithError({ code: "guest_input_too_large" });
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "Shorter" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(sessionState.submit).toHaveBeenCalledWith("Shorter");
    expect(composer).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Start new chat" })).toBeNull();
  });

  it("shows the same line for the per-user turn cap", () => {
    renderWithError({ ok: false, code: "agent_turn_limit", gatedBy: "user" });
    expect(
      screen.getByText(
        "Ask MCPJam has reached today's limit. It resets at 00:00 UTC.",
      ),
    ).toBeTruthy();
  });

  it("calls a refused claim temporary, because no reset lifts it", () => {
    renderWithError({ ok: false, code: "agent_billing_rejected" });
    expect(
      screen.getByText("Ask MCPJam is temporarily unavailable."),
    ).toBeTruthy();
  });

  it("never opens the out-of-credits dialog for any of them", () => {
    for (const code of [
      "platform_capacity",
      "agent_turn_limit",
      "agent_billing_rejected",
    ]) {
      expect(notifyMCPJamLimitError({ code })).toBe(false);
    }
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("shows the loop guard's sentence, not its 409 envelope", () => {
    const body = {
      code: "AGENT_STEP_LIMIT",
      message:
        "This reply reached its step limit, so it was stopped. Send a message to continue.",
      details: { reason: "step_limit", steps: 16, maxSteps: 16 },
    };
    renderWithError(body);
    expect(
      screen.getByText(
        "This reply reached its step limit, so it was stopped. Send a message to continue.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(JSON.stringify(body))).toBeNull();
  });

  // HONO-8W: a route error no Ask MCPJam parser knows used to print the whole
  // envelope, RPC and HTTP logs included (19 KB in the repro).
  it("shows a route error's own message, not its envelope and logs", () => {
    const body = {
      _rpcLogs: [{ eventId: "rpc:1", serverId: "mcpjam-docs" }],
      _httpLogs: [{ eventId: "rpc:2", serverId: "mcp-spec" }],
      code: "FORBIDDEN",
      message:
        "You don't have access to this project. Ask a project owner for access.",
      details: { code: "project_access_refused" },
    };
    renderWithError(body);
    expect(
      screen.getByText(
        "You don't have access to this project. Ask a project owner for access.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/_rpcLogs/)).toBeNull();
  });

  it("still shows a plain-text error as it arrived", () => {
    sessionState.error = new Error("The model returned no text");
    renderThread();
    expect(screen.getByText("The model returned no text")).toBeTruthy();
  });

  it("says why a turn stopped short of resuming, in one line", () => {
    sessionState.autoResumeNotice =
      "The reply was cut off. Send a message to continue.";
    renderThread();
    expect(
      screen.getByText("The reply was cut off. Send a message to continue."),
    ).toBeTruthy();
  });

  it("lets an error speak for itself instead of stacking the notice on it", () => {
    sessionState.autoResumeNotice =
      "The reply was cut off. Send a message to continue.";
    renderWithError({ ok: false, code: "agent_billing_rejected" });
    expect(
      screen.queryByText("The reply was cut off. Send a message to continue."),
    ).toBeNull();
  });
});
