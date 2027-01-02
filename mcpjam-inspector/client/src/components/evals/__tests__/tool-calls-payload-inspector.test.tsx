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
  it.each([null, 0])("shows incomplete call evidence with cap %s", (cap) => {
    const argumentsCopy = { _truncated: true };
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "read", arguments: { path: "notes" } }]}
        actual={[
          { toolName: "read", toolCallId: "call-1", arguments: argumentsCopy },
        ]}
        traceMessages={[
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolName: "read",
                toolCallId: "call-1",
                input: argumentsCopy,
                providerOptions: { mcpjam: { inexactArguments: true } },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolName: "read",
                toolCallId: "call-1",
                output: { type: "json", value: "contents" },
              },
            ],
          },
        ]}
        comparisonOptions={{ argumentMatching: "exact", maxExtraToolCalls: cap }}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: /1 read Couldn’t verify the expected arguments/,
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Tool call list" })).getAllByRole(
        "button",
      ),
    ).toHaveLength(1);
    expect(
      screen.getByRole("region", { name: "Expected arguments" }),
    ).toHaveTextContent('{"path":"notes"}');
    expect(
      screen.getByRole("region", { name: "Observed arguments" }),
    ).toHaveTextContent(JSON.stringify(argumentsCopy));
    expect(screen.getByRole("region", { name: "Tool result" })).toHaveTextContent(
      "contents",
    );
    const capWarning = screen.queryByText(
      /The iteration exceeded the allowed number of extra calls/,
    );
    expect(capWarning !== null).toBe(cap === 0);
  });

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
    expect(editors[1]).toHaveTextContent('{"notOutput":"first args"}');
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
    const fullRecord = within(outputPane).getByRole("button", { name: "Full payload" });
    expect(fullRecord).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(fullRecord);
    expect(fullRecord).toHaveAttribute("aria-pressed", "true");
    expect(within(outputPane).getAllByTestId("json-editor")).toHaveLength(1);
    expect(within(outputPane).getByTestId("json-editor")).toHaveTextContent('"type":"tool-result"');

    fireEvent.click(screen.getByRole("button", { name: /^2 read/ }));
    const secondOutputPane = screen.getByTestId("tool-call-output-pane");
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
    expect(within(card).getByTestId("tool-call-output-pane")).toHaveTextContent("ordinal output");
  });

  it("does not reuse a trace call already matched by ID for an ID-less row", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[]}
        actual={[
          { toolName: "read", arguments: { file: "second" }, toolCallId: "second" },
          { toolName: "read", arguments: { file: "first" } },
        ]}
        traceMessages={[
          { role: "assistant", content: [
            { type: "tool-call", toolName: "read", input: { file: "first" } },
            { type: "tool-call", toolName: "read", toolCallId: "second", input: { file: "second" } },
          ] },
          { role: "tool", content: [
            { type: "tool-result", toolCallId: "second", output: "second output" },
          ] },
        ]}
      />,
    );

    expect(screen.getByTestId("tool-call-output-pane")).toHaveTextContent("second output");
    fireEvent.click(screen.getByRole("button", { name: /^2 read/ }));
    expect(screen.getByTestId("tool-call-output-pane")).toHaveTextContent("No output recorded");
    expect(screen.getByRole("region", { name: "Observed arguments" })).toHaveTextContent('{"file":"first"}');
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
    expect(within(outputPane).queryByRole("button", { name: "Full payload" })).toBeNull();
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
    const fullRecord = within(outputPane).getByRole("button", { name: "Full payload" });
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
    expect(failing.querySelector("svg")).toHaveClass("lucide-circle-x", "text-destructive");
    expect(passing.querySelector("svg")).toHaveClass("lucide-circle-check", "text-success");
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

  it("keeps only recorded calls in the list when comparison is off", () => {
    const echo = { toolName: "echo", arguments: { message: "expected" } };
    render(
      <ToolCallsPayloadInspector
        expected={[echo]}
        actual={[echo]}
        traceMessages={[]}
        comparisonOptions={null}
      />,
    );

    expect(within(screen.getByRole("list", { name: "Tool call list" })).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("Expected call was not recorded.")).not.toBeInTheDocument();
  });

  it("shows the arguments used to find a mismatch when the trace request differs", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { message: "ready" } }]}
        actual={[{ toolName: "echo", arguments: { message: "late" }, toolCallId: "call-1" }]}
        traceMessages={[
          { role: "assistant", content: [
            { type: "tool-call", toolName: "echo", toolCallId: "call-1", input: { message: "ready" } },
          ] },
        ]}
      />,
    );

    expect(screen.getByText("Arguments didn’t match the expectation.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Observed arguments" })).toHaveTextContent('{"message":"late"}');
  });

  it.each([
    { kind: "string", args: "recorded input" },
    { kind: "array", args: ["recorded input"] },
    { kind: "empty string", args: "" },
  ])("reports an exact mismatch for a recorded $kind", ({ args }) => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: {} }]}
        actual={[{ toolName: "echo", arguments: args }]}
        traceMessages={[]}
        comparisonOptions={{ argumentMatching: "exact" }}
      />,
    );

    expect(
      screen.getByText("Arguments didn’t match the expectation."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Observed arguments" }),
    ).toHaveTextContent(JSON.stringify(args));
  });

  it.each([
    { kind: "string", args: "abc" },
    { kind: "array", args: [1, 2, 3] },
  ])("does not match a named argument against a $kind property", ({ args }) => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { length: 3 } }]}
        actual={[{ toolName: "echo", arguments: args }]}
        traceMessages={[]}
        comparisonOptions={{ argumentMatching: "partial" }}
      />,
    );

    expect(
      screen.getByText("Arguments didn’t match the expectation."),
    ).toBeInTheDocument();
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
      color: "text-success",
    },
    {
      label: "an exempt skill call with no extras allowed",
      origin: "builtin",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "Execution succeeded",
      color: "text-success",
    },
    {
      label: "an MCP tool named loadSkill",
      origin: "mcp",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "The iteration exceeded the allowed number of extra calls.",
      color: "text-destructive",
    },
    {
      label: "a tool with no recorded origin",
      origin: undefined,
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "Execution succeeded",
      color: "text-success",
    },
    {
      label: "MCPJam's own resource tool in a negative test",
      toolName: "read_mcp_resource",
      origin: "builtin",
      comparisonOptions: { isNegativeTest: true },
      status: "Execution succeeded",
      color: "text-success",
    },
    {
      label: "MCPJam's own resource tool with no extras allowed",
      toolName: "read_mcp_resource",
      origin: "builtin",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "Execution succeeded",
      color: "text-success",
    },
    {
      label: "a server's own tool named read_mcp_resource",
      toolName: "read_mcp_resource",
      origin: "mcp",
      comparisonOptions: { maxExtraToolCalls: 0 },
      status: "The iteration exceeded the allowed number of extra calls.",
      color: "text-destructive",
    },
  ] as const)(
    "uses the recorded origin for $label",
    ({ origin, comparisonOptions, status, color, ...row }) => {
      const toolName = "toolName" in row ? row.toolName : "loadSkill";
      render(
        <ToolCallsPayloadInspector
          expected={[]}
          actual={[{ toolName, arguments: {}, toolCallId: "skill" }]}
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
              name: toolName,
              category: "tool",
              startMs: 0,
              endMs: 1,
              toolCallId: "skill",
              toolName,
              toolOrigin: origin,
            },
          ]}
          comparisonOptions={comparisonOptions}
        />,
      );

      const button = screen.getByRole("button", { name: `1 ${toolName} ${status}` });
      expect(button.firstElementChild).toHaveClass(color);
    },
  );

  it("compares an account-aliased loadSkill alongside the built-in loadSkill", () => {
    render(
      <ToolCallsPayloadInspector
        expected={[{ toolName: "echo", arguments: { message: "expected" } }]}
        actual={[
          { toolName: "loadSkill", arguments: {}, toolCallId: "builtin-call" },
          { toolName: "loadSkill", arguments: {}, toolCallId: "account-call" },
          { toolName: "echo", arguments: { message: "observed" } },
        ]}
        traceMessages={[]}
        traceSpans={[
          {
            id: "builtin-span",
            name: "loadSkill",
            category: "tool",
            startMs: 0,
            endMs: 1,
            toolCallId: "builtin-call",
            toolName: "loadSkill",
            toolOrigin: "builtin",
          },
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
        name: "2 loadSkill The iteration exceeded the allowed number of extra calls.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "3 echo Arguments didn’t match the expectation.",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 loadSkill" })).toBeInTheDocument();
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
            id: "list-skill-files",
            name: "listSkillFiles",
            category: "tool",
            startMs: 0,
            endMs: 1,
            toolName: "listSkillFiles",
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
      ).toHaveClass("text-success");
    }
  });

  it.each([
    { mode: "exact" as const, color: "text-destructive" },
    { mode: "partial" as const, color: "text-success" },
    { mode: "ignore" as const, color: "text-success" },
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
