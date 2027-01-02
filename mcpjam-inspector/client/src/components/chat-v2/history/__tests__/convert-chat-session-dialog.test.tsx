import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatHistorySession } from "@/lib/apis/web/chat-history-api";

/**
 * The direct-history adapter names the case from the session's first prompt
 * with the cut `propose_eval_case` uses, never a bare 60-character slice.
 */

vi.mock("@/lib/apis/web/chat-history-api", () => ({
  getChatHistoryDetail: () => new Promise(() => {}),
}));

// Stub the shared core and surface the title the adapter seeds.
vi.mock("../convert-session-dialog-core", () => ({
  ConvertSessionDialogCore: (props: { summary: { title: string } | null }) => (
    <div data-testid="core" data-title={props.summary?.title ?? ""} />
  ),
}));

import { ConvertChatSessionDialog } from "../convert-chat-session-dialog";

function renderWith(session: Partial<ChatHistorySession>) {
  render(
    <ConvertChatSessionDialog
      open
      session={
        {
          _id: "cs_doc",
          chatSessionId: "chat-1",
          projectId: "proj-1",
          firstMessagePreview: "",
          ...session,
        } as ChatHistorySession
      }
      isAuthenticated
      projectId="proj-1"
      onOpenChange={vi.fn()}
      onImported={vi.fn()}
    />,
  );
  return screen.getByTestId("core").getAttribute("data-title");
}

describe("ConvertChatSessionDialog", () => {
  it("ends a long first prompt at a whole word, marked with an ellipsis", () => {
    expect(
      renderWith({
        firstMessagePreview:
          "Use the echo tool to say hello, then ask me which colour I like and wait for my answer so call back",
      }),
    ).toBe(
      "Use the echo tool to say hello, then ask me which colour I like and wait for my…",
    );
  });

  it("keeps a session's own title", () => {
    expect(
      renderWith({ customTitle: "Echo flow", firstMessagePreview: "say hi" }),
    ).toBe("Echo flow");
  });
});
