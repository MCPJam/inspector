import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToolCallsPayloadInspector } from "../tool-calls-payload-inspector";

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: { value: unknown }) => (
    <pre data-testid="json-editor">{JSON.stringify(value)}</pre>
  ),
}));

describe("ToolCallsPayloadInspector", () => {
  it("joins duplicate-name outputs by stored call identity", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[
          { toolName: "read", arguments: { expected: "first" } },
          { toolName: "read", arguments: { expected: "second" } },
        ]}
        actual={[
          { toolName: "read", arguments: { notOutput: "first args" } },
          { toolName: "read", arguments: { notOutput: "second args" } },
        ]}
        traceMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "read",
                input: { request: "first" },
              },
              {
                type: "tool-call",
                toolCallId: "call-2",
                toolName: "read",
                input: { request: "second" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call-2",
                toolName: "read",
                output: { type: "json", value: "second output" },
              },
              {
                type: "tool-result",
                toolCallId: "call-1",
                toolName: "read",
                output: { type: "json", value: "first output" },
              },
            ],
          },
        ]}
      />,
    );

    const cards = screen.getAllByTestId("tool-call-payload-card");
    expect(cards).toHaveLength(2);

    fireEvent.mouseDown(within(cards[0]).getByRole("tab", { name: "Output" }));
    expect(within(cards[0]).getByTestId("json-editor")).toHaveTextContent(
      "first output",
    );
    expect(within(cards[0]).getByTestId("json-editor")).not.toHaveTextContent(
      "second output",
    );

    fireEvent.mouseDown(within(cards[1]).getByRole("tab", { name: "Output" }));
    expect(within(cards[1]).getByTestId("json-editor")).toHaveTextContent(
      "second output",
    );
  });

  it("uses the stored call ordinal when trace identities are absent", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[]}
        actual={[{ toolName: "read", arguments: { marker: "stored args" } }]}
        traceMessages={[
          {
            role: "assistant",
            content: [{ type: "tool-call", toolName: "read", input: { id: 1 } }],
          },
          {
            role: "tool",
            content: [
              { type: "tool-result", toolName: "read", output: "ordinal output" },
            ],
          },
        ]}
      />,
    );

    const card = screen.getByTestId("tool-call-payload-card");
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Output" }));
    expect(within(card).getByTestId("json-editor")).toHaveTextContent(
      "ordinal output",
    );
  });

  it("shows missing output rather than reusing actual-call arguments", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[]}
        actual={[
          { toolName: "read", arguments: { shouldNotBecomeOutput: "args" } },
        ]}
        traceMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "read",
                input: { request: true },
              },
            ],
          },
        ]}
      />,
    );

    const card = screen.getByTestId("tool-call-payload-card");
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Output" }));
    expect(
      within(card).getByText("No output recorded for this call."),
    ).toBeInTheDocument();
    expect(within(card).queryByTestId("json-editor")).toBeNull();
    expect(
      within(card).getByTestId("tool-call-payload-status"),
    ).toHaveTextContent("Output not recorded");
  });

  it("keeps error and failed result payloads visible", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[]}
        actual={[
          {
            toolName: "read",
            arguments: { request: "failed" },
            toolCallId: "call-1",
            failed: true,
          },
        ]}
        traceMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "read",
                input: { request: "failed" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call-1",
                toolName: "read",
                isError: true,
                output: { type: "error-text", value: "stored failure payload" },
                error: "stored server error",
              },
            ],
          },
        ]}
      />,
    );

    const card = screen.getByTestId("tool-call-payload-card");
    expect(
      within(card).getByTestId("tool-call-payload-status"),
    ).toHaveTextContent("Failed");
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Output" }));
    const payloads = within(card).getAllByTestId("json-editor");
    expect(payloads[0]).toHaveTextContent("stored failure payload");
    expect(payloads[1]).toHaveTextContent("stored server error");
  });
});
