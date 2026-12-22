import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LiveTraceRawEmptyState } from "../live-trace-raw-empty";
import { SAMPLE_CHAT_RAW_REQUEST_PAYLOAD } from "../sample-chat-raw-payload";

vi.mock("../trace-raw-view", () => ({
  TraceRawView: () => <div data-testid="trace-raw-view-mock" />,
}));

describe("LiveTraceRawEmptyState", () => {
  it("renders sample caption and embedded raw JSON preview", () => {
    render(<LiveTraceRawEmptyState testId="raw-empty" />);

    const root = screen.getByTestId("raw-empty");
    expect(root).toBeInTheDocument();
    expect(
      within(root).getByTestId("raw-empty-sample-preview"),
    ).toBeInTheDocument();
    expect(within(root).getByTestId("trace-raw-view-mock")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Sample JSON request sent to the model, including the system prompt, tool definitions, chat messages, model replies, and tool results\. Your live request appears after you send a message\./,
      ),
    ).toBeInTheDocument();
  });

  it("includes assistant tool call, tool result, and model reply in the sample payload", () => {
    const roles = SAMPLE_CHAT_RAW_REQUEST_PAYLOAD.messages.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "tool", "assistant", "user"]);
  });
});
