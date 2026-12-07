import { describe, expect, it } from "vitest";
import {
  mergeMcpToolOriginMetadata,
  readMcpToolOriginServerId,
} from "@/shared/mcp-tool-origin-metadata";
import {
  adaptTraceToUiMessages,
  type TraceEnvelope,
} from "../trace-viewer-adapter";

const origin = (serverId: string) =>
  mergeMcpToolOriginMetadata(
    { mcpjam: { webClientMatch: "tool-use-id" } },
    serverId,
  );

/** A Claude web turn as the web client harness stores it, across two servers. */
const webTrace: TraceEnvelope = {
  traceVersion: 1,
  messages: [
    { role: "user", content: "Draw a box, then echo hi" },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "toolu_1",
          toolName: "create_view",
          input: { shape: "box" },
          providerExecuted: true,
          providerOptions: origin("excalidraw"),
        },
        {
          type: "tool-call",
          toolCallId: "toolu_2",
          toolName: "echo",
          input: { text: "hi" },
          providerExecuted: true,
          providerOptions: origin("mcpjam-echo"),
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "toolu_1",
          toolName: "create_view",
          output: { type: "json", value: { content: [] } },
          providerOptions: origin("excalidraw"),
        },
        {
          type: "tool-result",
          toolCallId: "toolu_2",
          toolName: "echo",
          output: {
            type: "json",
            value: { content: [{ type: "text", text: "hi" }] },
          },
          providerOptions: origin("mcpjam-echo"),
        },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "Done: a box and an echo." }],
    },
  ],
} as TraceEnvelope;

describe("adaptTraceToUiMessages for a web client turn", () => {
  it("keeps the prompt, the reply and each call against its own server", () => {
    const { messages } = adaptTraceToUiMessages({
      trace: webTrace,
      toolResultDisplay: "attached-to-tool",
    });
    const parts = messages.flatMap((message) =>
      message.parts.map((part) => ({ role: message.role, part })),
    );
    const text = (role: string) =>
      parts
        .filter((each) => each.role === role && each.part.type === "text")
        .map((each) => (each.part as { text: string }).text);

    expect(text("user")).toEqual(["Draw a box, then echo hi"]);
    expect(text("assistant")).toContain("Done: a box and an echo.");

    const calls = parts
      .map(
        (each) =>
          each.part as {
            type: string;
            toolCallId?: string;
            state?: string;
            callProviderMetadata?: unknown;
          },
      )
      .filter((part) => part.toolCallId);
    expect(
      calls.map((part) => [
        part.toolCallId,
        readMcpToolOriginServerId(part.callProviderMetadata),
      ]),
    ).toEqual([
      ["toolu_1", "excalidraw"],
      ["toolu_2", "mcpjam-echo"],
    ]);
    expect(calls.every((part) => part.state === "output-available")).toBe(true);
  });
});
