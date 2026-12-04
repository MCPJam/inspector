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

    const card = screen.getByTestId("tool-call-payload-card");
    expect(within(card).getByText("Expected arguments")).toBeInTheDocument();
    expect(within(card).getByText("Observed arguments")).toBeInTheDocument();
    const editors = within(card).getAllByTestId("json-editor");
    expect(editors).toHaveLength(3);
    expect(editors[0]).toHaveTextContent('{"expected":"first"}');
    expect(editors[1]).toHaveTextContent('{"request":"first"}');
    for (const editor of editors) {
      expect(editor).toHaveAttribute("data-line-numbers", "true");
      expect(editor).toHaveAttribute("data-collapsible", "false");
    }
    const outputPane = within(card).getByTestId("tool-call-output-pane");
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
    const fullRecord = within(outputPane).getByRole("button", { name: "Full record" });
    expect(fullRecord).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(fullRecord);
    expect(fullRecord).toHaveAttribute("aria-pressed", "true");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    expect(within(outputPane).getByTestId("json-editor")).toHaveTextContent('"type":"tool-result"');

    fireEvent.click(screen.getByRole("button", { name: /^2 read/ }));
    const secondOutputPane = screen.getByTestId("tool-call-output-pane");
    expect(within(secondOutputPane).getByRole("button", { name: "Full record" }))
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
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    const fullRecord = within(outputPane).getByRole("button", { name: "Full record" });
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
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    expect(within(outputPane).getByText("No output recorded for this call.")).toBeInTheDocument();
    expect(within(outputPane).queryByTestId("json-editor")).toBeNull();
    expect(within(outputPane).queryByRole("button", { name: "Full record" })).toBeNull();
    expect(card).toHaveTextContent("Execution status unavailable");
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
    expect(card).toHaveTextContent("Execution failed");
    const outputPane = within(card).getByTestId("tool-call-output-pane");
    const fullRecord = within(outputPane).getByRole("button", { name: "Full record" });
    const editor = within(outputPane).getByTestId("json-editor");
    expect(editor).toHaveTextContent("stored failure payload");
    fireEvent.click(fullRecord);
    expect(editor).toHaveTextContent("stored server error");
  });

  it("shows the failed icon and outcome banner only for the mismatching duplicate call", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[
          { toolName: "echo", arguments: { query: "one" } },
          { toolName: "echo", arguments: { query: "two" } },
        ]}
        actual={[
          { toolName: "echo", arguments: { query: "wrong" }, toolCallId: "bad" },
          { toolName: "echo", arguments: { query: "one" }, toolCallId: "good" },
        ]}
        traceMessages={[
          { role: "tool", content: [{ type: "tool-result", toolCallId: "bad", output: { ok: true } }] },
        ]}
      />,
    );

    const failing = screen.getByRole("button", { name: /^1 echo Arguments didn’t match/ });
    const passing = screen.getByRole("button", { name: "2 echo Matched expectation" });
    expect(failing.querySelector("svg")).toHaveClass("lucide-circle-x", "text-outcome-fail");
    expect(passing.querySelector("svg")).toHaveClass("lucide-circle-check", "text-outcome-pass");
    expect(failing).toHaveAttribute("aria-pressed", "true");
    const card = screen.getByTestId("tool-call-payload-card");
    expect(within(card).getByText("Execution succeeded")).toBeInTheDocument();
    const banner = within(card).getByRole("region", { name: "Arguments match failed" });
    expect(banner).toHaveTextContent("Arguments didn’t match the expectation.");
    expect(banner.querySelector("svg")).toHaveClass("lucide-circle-x");
    expect(within(card).getAllByTestId("json-editor")[0]).toHaveTextContent('{"query":"two"}');
    fireEvent.click(passing);
    expect(screen.getByTestId("tool-call-payload-card")).not.toHaveTextContent("Arguments didn’t match");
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

    fireEvent.click(screen.getByRole("button", { name: "2 search" }));
    expect(screen.getByRole("button", { name: "2 search" }).querySelector("svg")).toBeNull();
    expect(screen.getByTestId("tool-call-payload-card")).toHaveTextContent(
      "No expectation recorded for this call.",
    );
  });

  it.each([
    {
      label: "an exempt skill call in a negative test",
      origin: "builtin",
      comparisonOptions: { isNegativeTest: true },
      status: "Execution succeeded",
      color: "text-outcome-pass",
    },
    {
      label: "an exempt skill call with no extras allowed",
      origin: "builtin",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "Execution succeeded",
      color: "text-outcome-pass",
    },
    {
      label: "an MCP tool named loadSkill",
      origin: "mcp",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "The iteration exceeded the allowed number of extra calls.",
      color: "text-outcome-fail",
    },
    {
      label: "a tool with no recorded origin",
      origin: undefined,
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "Execution succeeded",
      color: "text-outcome-pass",
    },
  ] as const)(
    "uses the recorded origin for $label",
    ({ origin, comparisonOptions, status, color }) => {
      render(
        <ToolCallsPayloadInspector
          expected={[]}
          actual={[{ toolName: "loadSkill", arguments: {}, toolCallId: "skill" }]}
          traceMessages={[
            {
              role: "tool",
              content: [
                { type: "tool-result", toolCallId: "skill", output: { ok: true } },
              ],
            },
          ]}
          traceSpans={[
            {
              id: "skill-span",
              name: "loadSkill",
              category: "tool",
              startMs: 0,
              endMs: 1,
              toolCallId: "skill",
              toolName: "loadSkill",
              toolOrigin: origin,
            },
          ]}
          comparisonOptions={comparisonOptions}
        />,
      );

      const row = screen.getByRole("button", { name: `1 loadSkill ${status}` });
      expect(row.firstElementChild).toHaveClass(color);
    },
  );

  it("preserves argument comparisons when an MCP tool named loadSkill uses an account alias", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { message: "expected" } }]}
        actual={[
          { toolName: "loadSkill", arguments: {}, toolCallId: "account-call" },
          { toolName: "echo", arguments: { message: "observed" } },
        ]}
        traceMessages={[]}
        traceSpans={[
          {
            id: "account-span",
            name: "fixture_loadSkill",
            category: "tool",
            startMs: 0,
            endMs: 1,
            toolCallId: "account-call",
            toolName: "fixture_loadSkill",
            toolOrigin: "mcp",
          },
        ]}
        comparisonOptions={{ toolCallOrder: "ignore", maxExtraToolCalls: 0 }}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "1 loadSkill The iteration exceeded the allowed number of extra calls.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "2 echo Arguments didn’t match the expectation.",
      }),
    ).toBeInTheDocument();
  });

  it("compares an explicitly expected skill call after skipping an exempt one", () => {
    const expectedCalls = [
      { toolName: "loadSkill", arguments: { name: "pdf" } },
      { toolName: "echo", arguments: { message: "hello" } },
    ];
    render(
      <ToolCallsPayloadInspector
        expected={expectedCalls}
        actual={[{ toolName: "listSkillFiles", arguments: {} }, ...expectedCalls]}
        traceMessages={[]}
        traceSpans={[
          {
            id: "load-skill",
            name: "loadSkill",
            category: "tool",
            startMs: 0,
            endMs: 1,
            toolName: "loadSkill",
            toolOrigin: "builtin",
          },
        ]}
        comparisonOptions={{ toolCallOrder: "strict", maxExtraToolCalls: 0 }}
      />,
    );

    expect(screen.getByRole("button", { name: "1 listSkillFiles" })).toBeInTheDocument();
    for (const name of ["2 loadSkill", "3 echo"]) {
      expect(
        screen.getByRole("button", { name: `${name} Matched expectation` })
          .firstElementChild,
      ).toHaveClass("text-outcome-pass");
    }
  });

  it.each([
    { mode: "exact" as const, color: "text-outcome-fail" },
    { mode: "partial" as const, color: "text-outcome-pass" },
    { mode: "ignore" as const, color: "text-outcome-pass" },
  ])("uses $mode argument matching for the dot", ({ mode, color }) => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: {} }]}
        actual={[{ toolName: "echo", arguments: { message: "extra" } }]}
        traceMessages={[]}
        comparisonOptions={{ argumentMatching: mode }}
      />,
    );
    const row = screen.getByRole("button", { name: /^1 echo/ });
    expect(row.firstElementChild).toHaveClass(color);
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

    expect(screen.getByTestId("tool-call-payload-card")).toHaveAttribute("aria-label", "Call 1: expected foo, actual foo");
    fireEvent.click(screen.getByRole("button", { name: /^2 foo/ }));
    expect(screen.getByTestId("tool-call-payload-card")).toHaveAttribute("aria-label", "Call 2: expected foo, actual foo");
    fireEvent.click(screen.getByRole("button", { name: /^4 baz/ }));
    expect(screen.getByTestId("tool-call-payload-card")).toHaveTextContent("Expected call was not recorded.");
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

    fireEvent.click(screen.getByRole("button", { name: /^2 bar/ }));
    expect(screen.getByTestId("tool-call-payload-card")).toHaveAttribute("aria-label", "Call 2: expected No expectation, actual bar");
    fireEvent.click(screen.getByRole("button", { name: /^3 bar/ }));
    expect(screen.getByTestId("tool-call-payload-card")).toHaveAttribute("aria-label", "Call 3: expected No expectation, actual bar");
  });
});
