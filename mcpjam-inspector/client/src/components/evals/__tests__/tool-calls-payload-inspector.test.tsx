import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToolCallsPayloadInspector } from "../tool-calls-payload-inspector";

vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({
    value,
    showLineNumbers,
    collapsible,
  }: {
    value: unknown;
    showLineNumbers?: boolean;
    collapsible?: boolean;
  }) => (
    <pre
      data-testid="json-editor"
      data-line-numbers={String(showLineNumbers)}
      data-collapsible={String(collapsible)}
    >
      {JSON.stringify(value)}
    </pre>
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
    const rail = within(cards[0]).getByRole("tablist", { name: "Evidence for call 1" });
    expect(rail.parentElement).toHaveClass("sm:grid", "sm:grid-cols-[minmax(105px,.38fr)_minmax(0,1fr)]");
    expect(rail).not.toHaveClass("sm:w-56");
    expect(within(cards[0]).getByTestId("json-editor")).toHaveAttribute(
      "data-line-numbers",
      "true",
    );
    expect(within(cards[0]).getByTestId("json-editor")).toHaveAttribute(
      "data-collapsible",
      "false",
    );

    expect(within(cards[0]).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Expected arguments ",
      "Actual arguments ",
      "Tool result ",
    ]);
    expect(within(cards[0]).getAllByRole("tab")[0]).toHaveClass("h-8", "flex-none");
    fireEvent.mouseDown(within(cards[0]).getByRole("tab", { name: "Expected arguments" }));
    expect(within(cards[0]).getByText("Expected arguments · read")).toBeInTheDocument();
    expect(within(cards[0]).getByTestId("json-editor")).toHaveAttribute(
      "data-line-numbers",
      "true",
    );
    fireEvent.mouseDown(within(cards[0]).getByRole("tab", { name: "Tool result" }));
    const outputPane = within(cards[0]).getByTestId("tool-call-output-pane");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    expect(within(outputPane).getByTestId("json-editor")).toHaveAttribute(
      "data-line-numbers",
      "true",
    );
    expect(within(outputPane).getByTestId("json-editor")).toHaveAttribute(
      "data-collapsible",
      "false",
    );
    expect(within(outputPane).getByTestId("json-editor")).toHaveTextContent(
      "first output",
    );
    expect(within(outputPane).getByTestId("json-editor")).not.toHaveTextContent(
      "second output",
    );
    const fullRecord = within(outputPane).getByRole("button", { name: "Full payload" });
    expect(fullRecord).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(fullRecord);
    expect(fullRecord).toHaveAttribute("aria-pressed", "true");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    expect(within(outputPane).getByTestId("json-editor")).toHaveTextContent('"type":"tool-result"');

    fireEvent.mouseDown(within(cards[1]).getByRole("tab", { name: "Tool result" }));
    const secondOutputPane = within(cards[1]).getByTestId("tool-call-output-pane");
    expect(within(secondOutputPane).getByRole("button", { name: "Full payload" }))
      .toHaveAttribute("aria-pressed", "false");
    expect(within(secondOutputPane).getByTestId("json-editor")).toHaveTextContent(
      "second output",
    );
  });

  it("shows the canonical result and preserves the full record in the same pane", () => {
    const wrapper = {
      type: "json",
      value: { _meta: { source: "wrapper" }, content: [{ type: "text", text: "wrapped copy" }] },
    };
    const result = {
      _meta: { source: "result" },
      content: [{ type: "text", text: "canonical result" }],
      structuredContent: { answer: "recorded" },
    };
    const record = {
      type: "tool-result",
      toolCallId: "call-1",
      output: wrapper,
      result,
      error: "stored server error",
    };
    render(
      <ToolCallsPayloadInspector
        expected={[]}
        actual={[{ toolName: "read", arguments: {}, toolCallId: "call-1" }]}
        traceMessages={[
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", toolName: "read", input: {} }] },
          { role: "tool", content: [record] },
        ]}
      />,
    );

    const card = screen.getByTestId("tool-call-payload-card");
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Tool result" }));
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    const fullRecord = within(outputPane).getByRole("button", { name: "Full payload" });
    const editor = within(outputPane).getByTestId("json-editor");
    const primaryText = editor.textContent ?? "";
    expect(primaryText).toContain("canonical result");
    expect(primaryText.indexOf('"content"')).toBeLessThan(primaryText.indexOf('"structuredContent"'));
    expect(primaryText.indexOf('"structuredContent"')).toBeLessThan(primaryText.indexOf('"_meta"'));
    expect(within(card).queryByText("Output", { selector: "summary" })).toBeNull();
    expect(fullRecord).toHaveAttribute("aria-pressed", "false");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    fireEvent.click(fullRecord);
    expect(fullRecord).toHaveAttribute("aria-pressed", "true");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    expect(editor).toHaveTextContent(JSON.stringify(record));
    fireEvent.click(fullRecord);
    expect(fullRecord).toHaveAttribute("aria-pressed", "false");
    expect(editor).toHaveTextContent("canonical result");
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
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Tool result" }));
    expect(within(card).getByTestId("tool-call-output-pane")).toHaveTextContent("ordinal output");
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
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Tool result" }));
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    expect(within(outputPane).getByText("No output recorded for this call.")).toBeInTheDocument();
    expect(within(outputPane).queryByTestId("json-editor")).toBeNull();
    expect(within(outputPane).queryByRole("button", { name: "Full payload" })).toBeNull();
    expect(screen.getByTestId("tool-call-payload-summary")).toHaveTextContent(
      "Execution status unavailable",
    );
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
    expect(screen.getByTestId("tool-call-payload-summary")).toHaveTextContent(
      "Execution failed",
    );
    fireEvent.mouseDown(within(card).getByRole("tab", { name: "Tool result" }));
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    const fullRecord = within(outputPane).getByRole("button", { name: "Full payload" });
    const editor = within(outputPane).getByTestId("json-editor");
    expect(editor).toHaveTextContent("stored failure payload");
    fireEvent.click(fullRecord);
    expect(editor).toHaveTextContent("stored server error");
  });

  it("shows expected and actual names and makes an unrecorded expected call explicit", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[
          { toolName: "expected-search", arguments: { query: "one" } },
          { toolName: "expected-repeat", arguments: { query: "two" } },
        ]}
        actual={[{ toolName: "actual-search", arguments: { query: "wrong" }, toolCallId: "actual-1" }]}
        traceMessages={[
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "actual-1", toolName: "actual-search", input: { query: "wrong" } }] },
          { role: "tool", content: [{ type: "tool-result", toolCallId: "actual-1", output: { ok: true } }] },
        ]}
        argumentCheckPassed={false}
      />,
    );

    const cards = screen.getAllByTestId("tool-call-payload-card");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("expected-search → actual-search")).toBeInTheDocument();
    expect(screen.getAllByTestId("tool-call-payload-summary")).toHaveLength(1);
    expect(screen.getByTestId("tool-call-payload-summary")).toHaveTextContent("Execution status unavailable");
    expect(screen.getByLabelText("Overall argument check: Failed")).toBeInTheDocument();
    expect(screen.getByTestId("tool-call-payload-summary")).toHaveTextContent("Mismatch");
    expect(within(cards[0]).getByText("Execution succeeded")).toBeInTheDocument();
    expect(within(cards[0]).queryByText("Mismatch")).toBeNull();
    fireEvent.mouseDown(within(cards[0]).getByRole("tab", { name: "Expected arguments" }));
    expect(within(cards[0]).getByText("Expected arguments · expected-search")).toBeInTheDocument();
    expect(within(cards[1]).queryByText("Failed")).toBeNull();
    fireEvent.mouseDown(within(cards[1]).getByRole("tab", { name: "Expected arguments" }));
    expect(within(cards[1]).getByText("Expected arguments · expected-repeat")).toBeInTheDocument();
  });

  it("shows extra actual calls without an expectation", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { message: "expected" } }]}
        actual={[
          { toolName: "echo", arguments: { message: "expected" }, toolCallId: "call-1" },
          { toolName: "search", arguments: { query: "extra" }, toolCallId: "call-2" },
        ]}
        traceMessages={[
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", toolName: "echo", input: { message: "expected" } }] },
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-2", toolName: "search", input: { query: "extra" } }] },
        ]}
      />,
    );

    const cards = screen.getAllByTestId("tool-call-payload-card");
    expect(cards).toHaveLength(2);
    expect(within(cards[1]).getByText("search")).toBeInTheDocument();
    fireEvent.mouseDown(within(cards[1]).getByRole("tab", { name: "Expected arguments" }));
    expect(within(cards[1]).getByText("Expected arguments · No expectation")).toBeInTheDocument();
    expect(within(cards[1]).getByText("No expectation recorded for this call.")).toBeInTheDocument();
  });

  it("keeps retries paired and preserves unmatched expected calls", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[
          { toolName: "foo", arguments: { id: 1 } },
          { toolName: "bar", arguments: {} },
          { toolName: "baz", arguments: {} },
        ]}
        actual={[
          { toolName: "foo", arguments: { id: 1 }, toolCallId: "failed", failed: true },
          { toolName: "foo", arguments: { id: 1 }, toolCallId: "retry" },
          { toolName: "bar", arguments: {}, toolCallId: "bar" },
        ]}
        traceMessages={[
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "failed", toolName: "foo", input: { id: 1 } }] },
          { role: "tool", content: [{ type: "tool-result", toolCallId: "failed", isError: true, error: "failed" }] },
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "retry", toolName: "foo", input: { id: 1 } }] },
          { role: "tool", content: [{ type: "tool-result", toolCallId: "retry", output: { ok: true } }] },
          { role: "assistant", content: [{ type: "tool-call", toolCallId: "bar", toolName: "bar", input: {} }] },
          { role: "tool", content: [{ type: "tool-result", toolCallId: "bar", output: { ok: true } }] },
        ]}
      />,
    );

    const cards = screen.getAllByTestId("tool-call-payload-card");
    expect(cards).toHaveLength(4);
    expect(cards[0]).toHaveAttribute("aria-label", "Call 1: expected foo, actual foo");
    expect(cards[1]).toHaveAttribute("aria-label", "Call 2: expected foo, actual foo");
    expect(cards[2]).toHaveAttribute("aria-label", "Call 3: expected bar, actual bar");
    expect(cards[3]).toHaveAttribute("aria-label", "Call 4: expected baz, actual Not recorded");
    expect(within(cards[3]).getByText("Expected call was not recorded.")).toBeInTheDocument();
  });

  it("does not reuse an expectation for an unmatched actual retry", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "foo", arguments: { id: 1 } }]}
        actual={[
          { toolName: "foo", arguments: { id: 1 }, toolCallId: "foo" },
          { toolName: "bar", arguments: { id: 2 }, toolCallId: "failed-bar", failed: true },
          { toolName: "bar", arguments: { id: 2 }, toolCallId: "retry-bar" },
        ]}
        traceMessages={[]}
      />,
    );

    const cards = screen.getAllByTestId("tool-call-payload-card");
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveAttribute("aria-label", "Call 1: expected foo, actual foo");
    expect(cards[1]).toHaveAttribute("aria-label", "Call 2: expected No expectation, actual bar");
    expect(cards[2]).toHaveAttribute("aria-label", "Call 3: expected No expectation, actual bar");
  });

  it("wraps the evidence tab strip on narrow screens instead of requiring horizontal scroll", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { message: "orbit-ready" } }]}
        actual={[{ toolName: "echo", arguments: { message: "orbit-ready" }, toolCallId: "call-1" }]}
        traceMessages={[]}
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "Evidence for call 1" });
    expect(tablist).toHaveClass("flex-wrap", "w-full");
    expect(tablist).not.toHaveClass("overflow-x-auto");
  });
});
