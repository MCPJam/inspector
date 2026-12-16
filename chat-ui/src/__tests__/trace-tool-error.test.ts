import { describe, expect, it } from "vitest";
import {
  adaptTraceToUiMessages,
  describeTraceTransportErrorReason,
  readTraceToolErrorDetail,
} from "../trace";

describe("trace-tool-error display enrichment", () => {
  const baseMessages = [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "tc-1",
          toolName: "check_inventory",
          input: { sku: "SKU-1" },
          providerOptions: { mcpjam: { serverId: "srv-orders" } },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tc-1",
          toolName: "check_inventory",
          output: { type: "error-text", value: "fetch failed" },
        },
      ],
    },
  ];

  it("enriches transport and timeout tool errors with saved serverName and reason", () => {
    const { messages } = adaptTraceToUiMessages({
      trace: {
        messages: baseMessages,
        serverNamesById: { "srv-orders": "orders-server" },
        spans: [
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            mcpServerName: "server-a",
            errorSource: "transport",
            errorType: "ECONNREFUSED",
          },
        ],
      },
    });

    const parts = messages[0]?.parts ?? [];
    const toolPart = parts.find((p) => p.type === "dynamic-tool");
    const textPart = parts.find((p) => p.type === "text");
    expect(readTraceToolErrorDetail(toolPart)).toEqual({
      serverName: "orders-server",
      errorType: "ECONNREFUSED",
      errorReason: "connection refused (ECONNREFUSED)",
    });
    expect(textPart && "text" in textPart ? textPart.text : "").toBe(
      "orders-server (connection refused (ECONNREFUSED)): fetch failed",
    );
  });

  it("falls back to mcpServerName then raw serverId when saved server is absent (deleted or old backend)", () => {
    const withSelfReported = adaptTraceToUiMessages({
      trace: {
        messages: baseMessages,
        spans: [
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            mcpServerName: "server-a",
            errorSource: "transport",
            errorType: "503",
          },
        ],
      },
    });
    const text1 = withSelfReported.messages[0]?.parts.find(
      (p) => p.type === "text",
    );
    expect(text1 && "text" in text1 ? text1.text : "").toBe(
      "server-a (HTTP 503): fetch failed",
    );

    const withIdOnly = adaptTraceToUiMessages({
      trace: {
        messages: baseMessages,
        spans: [
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            errorSource: "client",
            errorType: "timeout",
          },
        ],
      },
    });
    const text2 = withIdOnly.messages[0]?.parts.find((p) => p.type === "text");
    expect(text2 && "text" in text2 ? text2.text : "").toBe(
      "srv-orders (timed out): fetch failed",
    );
  });

  it("does not style normal tool errors, JSON-RPC errors, or 4xx statuses as server outages", () => {
    expect(describeTraceTransportErrorReason("tool", "tool_error")).toBeUndefined();
    expect(describeTraceTransportErrorReason("server", "-32602")).toBeUndefined();
    expect(describeTraceTransportErrorReason("transport", "401")).toBeUndefined();
    expect(describeTraceTransportErrorReason("transport", "429")).toBeUndefined();

    const { messages } = adaptTraceToUiMessages({
      trace: {
        messages: baseMessages,
        serverNamesById: { "srv-orders": "orders-server" },
        spans: [
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            mcpServerName: "server-a",
            errorSource: "tool",
            errorType: "tool_error",
          },
        ],
      },
    });
    const parts = messages[0]?.parts ?? [];
    const toolPart = parts.find((p) => p.type === "dynamic-tool");
    const textPart = parts.find((p) => p.type === "text");
    expect(readTraceToolErrorDetail(toolPart)).toBeUndefined();
    expect(textPart && "text" in textPart ? textPart.text : "").toBe(
      "Tool error: fetch failed",
    );
  });

  it("keeps today's exact text for old sessions without span metadata", () => {
    const { messages } = adaptTraceToUiMessages({
      trace: { messages: baseMessages },
    });
    const textPart = messages[0]?.parts.find((p) => p.type === "text");
    expect(textPart && "text" in textPart ? textPart.text : "").toBe(
      "Tool error: fetch failed",
    );
  });

  it("merges sibling error spans without losing mcpServerName from the tool span", () => {
    const { messages } = adaptTraceToUiMessages({
      trace: {
        messages: baseMessages,
        spans: [
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            mcpServerName: "server-a",
            errorSource: "client",
            errorType: "timeout",
          },
          {
            toolCallId: "tc-1",
            serverId: "srv-orders",
            mcpServerName: null,
            errorSource: "client",
            errorType: "timeout",
          },
        ],
      },
    });
    const textPart = messages[0]?.parts.find((p) => p.type === "text");
    expect(textPart && "text" in textPart ? textPart.text : "").toBe(
      "server-a (timed out): fetch failed",
    );
  });

  it("maps _OTHER, undici transport codes, and unmapped transport errorTypes to plain labels", () => {
    expect(describeTraceTransportErrorReason("transport", "_OTHER")).toBe(
      "server unreachable",
    );
    expect(
      describeTraceTransportErrorReason("transport", "UND_ERR_SOCKET"),
    ).toBe("connection closed");
    expect(
      describeTraceTransportErrorReason("transport", "UND_ERR_CONNECT_TIMEOUT"),
    ).toBe("timed out");
    expect(
      describeTraceTransportErrorReason("transport", "UND_ERR_HEADERS_TIMEOUT"),
    ).toBe("timed out");
    expect(describeTraceTransportErrorReason("transport", "SEND_FAILED")).toBe(
      "transport error (SEND_FAILED)",
    );
  });
});
