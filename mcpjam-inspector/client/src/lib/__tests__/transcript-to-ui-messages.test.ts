import { convertToModelMessages } from "ai";
import { describe, expect, it } from "vitest";
import { hydratedToolResultOutput } from "@/shared/hydrated-tool-output";
import {
  buildRawToolResultOverrides,
  mergeTranscriptToolResults,
  preserveHydratedMessageIds,
  transcriptToUIMessages,
} from "../transcript-to-ui-messages";

describe("transcriptToUIMessages", () => {
  const approvalTranscript = () => [
    { role: "user", content: "Run the command" },
    { role: "assistant", content: [
      { type: "tool-call", toolCallId: "call", toolName: "exec", input: { command: "pwd" }, providerExecuted: true },
      { type: "tool-call", toolCallId: "call", toolName: "exec", input: { command: "pwd" }, providerExecuted: true },
      { type: "tool-approval-request", approvalId: "approval", toolCallId: "call" },
    ] },
  ];

  it("restores a pending harness approval once, with execution ownership", async () => {
    const messages = transcriptToUIMessages(approvalTranscript());
    expect(messages[1].parts).toEqual([expect.objectContaining({
      type: "dynamic-tool", toolCallId: "call", providerExecuted: true,
      state: "approval-requested", approval: { id: "approval" },
    })]);
    const model = await convertToModelMessages(messages);
    expect(model[1].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool-approval-request", approvalId: "approval", toolCallId: "call" }),
    ]));
  });

  it("restores an answered approval without asking again", () => {
    const messages = transcriptToUIMessages([
      ...approvalTranscript(),
      { role: "tool", content: [{ type: "tool-approval-response", approvalId: "approval", approved: true }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "call", output: { type: "text", value: "/workspace" } }] },
    ]);
    expect(messages[1].parts).toEqual([expect.objectContaining({
      state: "output-available", approval: { id: "approval", approved: true },
    })]);
  });

  it("keeps a denied approval denied after reload", () => {
    const messages = transcriptToUIMessages([
      ...approvalTranscript(),
      { role: "tool", content: [{ type: "tool-approval-response", approvalId: "approval", approved: false, reason: "Declined" }] },
    ]);
    expect(messages[1].parts).toEqual([expect.objectContaining({
      state: "output-denied", approval: { id: "approval", approved: false, reason: "Declined" },
    })]);
  });

  it("keeps earlier harness calls in the message receiving continuation results", async () => {
    const messages = transcriptToUIMessages([
      ...approvalTranscript(),
      { role: "tool", content: [{ type: "tool-approval-response", approvalId: "approval", approved: true }] },
      { role: "assistant", content: [
        { type: "tool-call", toolCallId: "mcp", toolName: "wiki", input: {}, providerExecuted: true },
        { type: "tool-approval-request", approvalId: "mcp-approval", toolCallId: "mcp" },
      ] },
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[1].parts).toEqual([
      expect.objectContaining({ toolCallId: "call", state: "approval-responded" }),
      expect.objectContaining({ toolCallId: "mcp", state: "approval-requested" }),
    ]);
    const model = await convertToModelMessages(messages);
    expect(model[1].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool-call", toolCallId: "call" }),
      expect.objectContaining({ type: "tool-call", toolCallId: "mcp" }),
    ]));
  });

  it("converts basic user/assistant transcript to UIMessages", () => {
    const transcript = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there!" },
    ];

    const messages = transcriptToUIMessages(transcript);
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("user");
    expect(messages[0].parts).toEqual([{ type: "text", text: "Hello" }]);
    expect(messages[1].role).toBe("assistant");
    expect(messages[1].parts).toEqual([{ type: "text", text: "Hi there!" }]);
  });

  it("handles array content parts", () => {
    const transcript = [
      {
        role: "user",
        content: [
          { type: "text", text: "First" },
          { type: "text", text: "Second" },
        ],
      },
    ];

    const messages = transcriptToUIMessages(transcript);
    expect(messages).toHaveLength(1);
    expect(messages[0].parts).toHaveLength(2);
    expect(messages[0].parts[0]).toEqual({ type: "text", text: "First" });
    expect(messages[0].parts[1]).toEqual({ type: "text", text: "Second" });
  });

  it("merges role:tool tool-result rows into the matching assistant tool-call", () => {
    const transcript = [
      { role: "user", content: "search for cats" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Searching..." },
          {
            type: "tool-call",
            toolCallId: "call-search-1",
            toolName: "search",
            args: { q: "cats" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-search-1",
            result: { results: [] },
          },
        ],
      },
      { role: "assistant", content: "No results found." },
    ];

    const merged = mergeTranscriptToolResults(transcript);
    expect(merged).toHaveLength(3);
    expect((merged[1] as { role?: string }).role).toBe("assistant");
    const assistantContent = (merged[1] as { content: unknown[] }).content;
    const toolCallPart = assistantContent.find(
      (p) => (p as { type?: string }).type === "tool-call",
    ) as { result?: unknown };
    expect(toolCallPart.result).toEqual({ results: [] });

    const messages = transcriptToUIMessages(transcript);
    expect(messages).toHaveLength(3);
    expect(messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "assistant",
    ]);

    const toolPart = messages[1].parts.find(
      (p) => p.type === "dynamic-tool",
    ) as
      | { type: "dynamic-tool"; toolCallId: string; output: unknown }
      | undefined;
    expect(toolPart).toBeDefined();
    expect(toolPart!.output).toEqual({ results: [] });
  });

  it("merges multiple tool-result parts from one tool message", () => {
    const transcript = [
      { role: "user", content: "run two tools" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "a",
            toolName: "foo",
            args: {},
          },
          {
            type: "tool-call",
            toolCallId: "b",
            toolName: "bar",
            args: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "a", output: { x: 1 } },
          { type: "tool-result", toolCallId: "b", output: { y: 2 } },
        ],
      },
      { role: "assistant", content: "done" },
    ];

    const messages = transcriptToUIMessages(transcript);
    const invocations = messages[1].parts.filter(
      (p) => p.type === "dynamic-tool",
    ) as Array<{
      toolCallId: string;
      output: unknown;
    }>;
    expect(invocations).toHaveLength(2);
    expect(invocations[0].output).toEqual({ x: 1 });
    expect(invocations[1].output).toEqual({ y: 2 });
  });

  it("matches tool-call id fallback to tool-result toolCallId", () => {
    const transcript = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            id: "legacy-id",
            toolName: "t",
            args: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "legacy-id",
            result: { ok: true },
          },
        ],
      },
    ];

    const messages = transcriptToUIMessages(transcript);
    const toolPart = messages[0].parts[0] as {
      type: string;
      output: unknown;
    };
    expect(toolPart.type).toBe("dynamic-tool");
    expect(toolPart.output).toEqual({ ok: true });
  });

  it("prefers raw tool output when a simplified result is also present", () => {
    const rawOutput = {
      type: "json",
      value: {
        _meta: {
          ui: { resourceUri: "ui://widget/create-view.html" },
          _serverId: "server-1",
        },
        structuredContent: { checkpointId: "checkpoint-1" },
      },
    };
    const simplifiedResult = {
      structuredContent: { checkpointId: "checkpoint-1" },
    };
    const transcript = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-widget-1",
            toolName: "create_view",
            args: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-widget-1",
            output: rawOutput,
            result: simplifiedResult,
          },
        ],
      },
    ];

    const merged = mergeTranscriptToolResults(transcript);
    const mergedToolCall = ((merged[0] as { content: unknown[] }).content[0] ??
      {}) as {
      output?: unknown;
      result?: unknown;
    };
    expect(mergedToolCall.output).toEqual(rawOutput);
    expect(mergedToolCall.result).toEqual(simplifiedResult);

    const messages = transcriptToUIMessages(transcript);
    const toolPart = messages[0].parts[0] as {
      type: string;
      output: unknown;
    };
    expect(toolPart.type).toBe("dynamic-tool");
    expect(toolPart.output).toEqual(rawOutput);
  });

  it("prefers raw MCP result over model-visible image output during hydration", () => {
    const rawMcpResult = {
      content: [
        {
          type: "image",
          data: "aGVsbG8=",
          mimeType: "image/png",
        },
      ],
    };
    const modelVisibleOutputs = [
      {
        type: "json",
        value: {
          type: "content",
          value: [
            {
              type: "media",
              data: "aGVsbG8=",
              mediaType: "image/png",
            },
          ],
        },
      },
      {
        type: "content",
        value: [{ type: "text", text: "[image omitted: too large]" }],
      },
    ];

    for (const modelVisibleOutput of modelVisibleOutputs) {
      const transcript = [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "call-image-1",
              toolName: "return_image",
              args: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-image-1",
              output: modelVisibleOutput,
              result: rawMcpResult,
            },
          ],
        },
      ];

      const messages = transcriptToUIMessages(transcript);
      const toolPart = messages[0].parts[0] as {
        type: string;
        output: unknown;
      };
      expect(toolPart.type).toBe("dynamic-tool");
      expect(toolPart.output).toEqual(rawMcpResult);
    }
  });

  it.each(["valid", "malformed"])(
    "keeps %s owned App control in hydrated raw output without catalog fallback",
    (kind) => {
      const control =
        kind === "valid"
          ? {
              instanceToken: "A".repeat(43),
              projectId: "disposable-project",
              workspaceId: "disposable-thread",
              hostId: "chatgpt",
              serverId: "saved-id",
            }
          : { instanceToken: "invalid" };
      const result = {
        content: [{ type: "text", text: "Opened library" }],
        structuredContent: { ready: true },
        _meta: { "mcpjam/model-app": control },
      };
      const output = { type: "json", value: { content: result.content } };
      const transcript = [
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolName: "cad.library",
              toolCallId: "owned-call",
              args: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "owned-call",
              result,
              output,
            },
          ],
        },
      ];
      const hydrated = transcriptToUIMessages(transcript)[0].parts[0] as any;
      expect(hydrated.output).toEqual(result);
      expect(hydratedToolResultOutput({ result, output })).toEqual(result);
      // Selection neither invents a token nor changes persisted data.
      expect(transcript[1].content[0].result).toBe(result);
    },
  );

  it("retains failed owned model output instead of mounting its stale raw result", () => {
    const result = {
      _meta: { "mcpjam/model-app": { instanceToken: "A".repeat(43) } },
    };
    const output = {
      type: "error-text",
      value: "INSTANCE_BINDING_UNAVAILABLE",
    };
    expect(hydratedToolResultOutput({ result, output })).toEqual(output);
  });

  it("merged tool history converts with convertToModelMessages", async () => {
    const transcript = [
      { role: "user", content: "search for cats" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Searching..." },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "search",
            args: { q: "cats" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            result: { hits: 0 },
          },
        ],
      },
      { role: "assistant", content: "No hits." },
    ];

    const messages = transcriptToUIMessages(transcript);
    const modelMessages = await convertToModelMessages(messages);
    expect(Array.isArray(modelMessages)).toBe(true);
    expect(modelMessages.length).toBeGreaterThanOrEqual(3);
  });

  it("hydrates a tool-call with no tool-result as unresolved (input-available)", async () => {
    // SEP-2350: a turn suspended for scope step-up persists the assistant
    // tool-call WITHOUT a tool row. Hydrating it as "output-available" with a
    // synthetic `{}` output made the resent history look resolved server-side,
    // so the post-authorization resume found no unresolved tool-call and
    // silently no-oped (the chat appeared stuck after authorizing).
    const transcript = [
      { role: "user", content: "call the protected tool" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-suspended-1",
            toolName: "get_data",
            args: { q: "x" },
          },
        ],
      },
    ];

    const messages = transcriptToUIMessages(transcript);
    const toolPart = messages[1].parts[0] as any;
    expect(toolPart.state).toBe("input-available");
    expect(toolPart).not.toHaveProperty("output");

    // The server-side resume gate keys on the converted model history holding
    // a tool-call with NO tool-result for this id.
    const modelMessages = await convertToModelMessages(messages);
    const hasToolResult = modelMessages.some(
      (message) =>
        message.role === "tool" &&
        (message.content as any[]).some(
          (part) => part?.toolCallId === "call-suspended-1",
        ),
    );
    expect(hasToolResult).toBe(false);
    const assistantToolCall = modelMessages
      .filter((message) => message.role === "assistant")
      .flatMap((message) => message.content as any[])
      .find((part) => part?.type === "tool-call");
    expect(assistantToolCall?.toolCallId).toBe("call-suspended-1");
  });

  it("keeps a resolved tool-call output-available even when its output is empty", () => {
    const transcript = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-empty-1",
            toolName: "noop",
            args: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "call-empty-1", output: {} },
        ],
      },
    ];

    const messages = transcriptToUIMessages(transcript);
    const toolPart = messages[0].parts[0] as any;
    expect(toolPart.state).toBe("output-available");
    expect(toolPart.output).toEqual({});
  });

  it("preserves MCP tool origin metadata through transcript hydration", async () => {
    const transcript = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-image-1",
            toolName: "qa_return_linked_image_resource",
            args: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-image-1",
            output: {
              content: [
                {
                  type: "resource_link",
                  uri: "mcp://images/one",
                  name: "one.png",
                  mimeType: "image/png",
                },
              ],
            },
            providerOptions: { mcpjam: { serverId: "srv-1" } },
          },
        ],
      },
    ];

    const messages = transcriptToUIMessages(transcript);
    const toolPart = messages[0].parts[0] as any;
    expect(toolPart.callProviderMetadata).toMatchObject({
      mcpjam: {
        serverId: "srv-1",
        originalResult: {
          content: [expect.objectContaining({ type: "resource_link" })],
        },
      },
    });

    const modelMessages = await convertToModelMessages(messages);
    const assistantToolCall = (modelMessages[0].content as any[])[0];
    expect(assistantToolCall.providerOptions).toMatchObject({
      mcpjam: {
        serverId: "srv-1",
        originalResult: {
          content: [
            { type: "resource_link", uri: "mcp://images/one" },
          ],
        },
      },
    });

    const toolMessage = modelMessages.find(
      (message) => message.role === "tool",
    ) as any;
    expect(toolMessage.content[0].providerOptions).toMatchObject({
      mcpjam: {
        serverId: "srv-1",
        originalResult: {
          content: [
            { type: "resource_link", uri: "mcp://images/one" },
          ],
        },
      },
    });
  });

  it("keeps the provenance the server stored with a reply and a tool result (MJ-009)", async () => {
    const toolResult = {
      type: "tool-result",
      toolCallId: "call-1",
      toolName: "list_issues",
      output: {
        type: "content",
        value: [{ type: "media", data: "AAAA", mediaType: "image/png" }],
      },
      result: { content: [{ type: "image", data: "AAAA" }] },
      providerOptions: {
        mcpjam: { serverId: "linear", resultSig: "mjpv1.result" },
      },
    };
    const transcript = [
      { role: "user", content: "What's open?" },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Checking.",
            providerOptions: { mcpjam: { textSig: "mjpv1.text" } },
          },
          {
            type: "reasoning",
            text: "Look it up.",
            providerOptions: { mcpjam: { textSig: "mjpv1.reasoning" } },
          },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "list_issues",
            input: { state: "open" },
          },
        ],
      },
      { role: "tool", content: [toolResult] },
    ];

    const [, assistant] = transcriptToUIMessages(transcript);
    const [text, reasoning, tool] = assistant.parts as any[];
    expect(text).toEqual({
      type: "text",
      text: "Checking.",
      providerMetadata: { mcpjam: { textSig: "mjpv1.text" } },
    });
    // Stored reasoning comes back as text, with its signature.
    expect(reasoning).toEqual({
      type: "text",
      text: "Look it up.",
      providerMetadata: { mcpjam: { textSig: "mjpv1.reasoning" } },
    });
    expect(tool.callProviderMetadata.mcpjam).toMatchObject({
      serverId: "linear",
      resultSig: "mjpv1.result",
    });
    // The server signs exactly the output the browser rebuilds.
    expect(tool.output).toEqual(hydratedToolResultOutput(toolResult));

    // And the signature reaches the model message the server receives.
    const model = await convertToModelMessages(
      transcriptToUIMessages(transcript),
    );
    const modelText = (model[1] as any).content.find(
      (part: any) => part.type === "text",
    );
    expect(modelText.providerOptions.mcpjam.textSig).toBe("mjpv1.text");
  });

  it("generates IDs when not present", () => {
    const transcript = [{ role: "user", content: "Hi" }];
    const messages = transcriptToUIMessages(transcript);
    expect(messages[0].id).toBeTruthy();
    expect(typeof messages[0].id).toBe("string");
  });

  it("uses stable fallback IDs across repeated hydration", () => {
    const transcript = [
      { role: "user", content: "draw a dog" },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "create_view",
            args: { prompt: "draw a dog" },
          },
        ],
      },
    ];

    const first = transcriptToUIMessages(transcript);
    const second = transcriptToUIMessages(transcript);

    expect(first.map((message) => message.id)).toEqual(
      second.map((message) => message.id),
    );
    expect(first[1].parts[0]).toMatchObject(second[1].parts[0]);
  });

  it("preserves existing IDs", () => {
    const transcript = [{ id: "msg-123", role: "user", content: "Hi" }];
    const messages = transcriptToUIMessages(transcript);
    expect(messages[0].id).toBe("msg-123");
  });

  it("preserves live widget message IDs when same-session hydration returns the same tool call", () => {
    const currentMessages = [
      {
        id: "live-user-start-game",
        role: "user",
        parts: [{ type: "text", text: "Execute `start_game`" }],
        metadata: { timestampMs: 100 },
      },
      {
        id: "live-assistant-start-game",
        role: "assistant",
        metadata: { timestampMs: 200 },
        parts: [
          { type: "text", text: "Invoked `start_game`" },
          {
            type: "dynamic-tool",
            toolCallId: "playground-widget-1",
            toolName: "start_game",
            state: "output-available",
            input: {},
            output: { board: Array(9).fill("_") },
          },
        ],
      },
    ] as any;
    const hydratedMessages = transcriptToUIMessages([
      {
        role: "user",
        content: [{ type: "text", text: "Execute `start_game`" }],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Invoked `start_game`" },
          {
            type: "tool-call",
            toolCallId: "playground-widget-1",
            toolName: "start_game",
            args: {},
            output: { board: ["_", "X", "_", "_", "_", "_", "_", "_", "_"] },
          },
        ],
      },
    ]);

    const stabilized = preserveHydratedMessageIds(
      currentMessages,
      hydratedMessages,
    );

    expect(stabilized[0].id).toBe("live-user-start-game");
    expect(stabilized[1].id).toBe("live-assistant-start-game");
    expect(stabilized[0].metadata).toMatchObject({ timestampMs: 100 });
    expect(stabilized[1].metadata).toMatchObject({ timestampMs: 200 });
    expect((stabilized[1].parts[1] as any).output).toEqual({
      board: ["_", "X", "_", "_", "_", "_", "_", "_", "_"],
    });
  });

  it("returns empty array for non-array input", () => {
    expect(transcriptToUIMessages(null as any)).toEqual([]);
    expect(transcriptToUIMessages(undefined as any)).toEqual([]);
    expect(transcriptToUIMessages("not an array" as any)).toEqual([]);
  });

  it("handles empty transcript", () => {
    expect(transcriptToUIMessages([])).toEqual([]);
  });

  it("handles string content on messages", () => {
    const transcript = [
      { role: "assistant", content: "Simple string response" },
    ];
    const messages = transcriptToUIMessages(transcript);
    expect(messages[0].parts).toEqual([
      { type: "text", text: "Simple string response" },
    ]);
  });
});

describe("persisted supplied App image", () => {
  const image = "data:image/png;base64,AAAA";
  it("restores a stored image larger than the default update budget", () => {
    // Admitted under the client's policy when it was stored.
    const large = "data:image/png;base64," + "AAAA".repeat(100000);
    const messages = transcriptToUIMessages([
      {
        role: "user",
        content: [{ type: "file", mediaType: "image/png", data: large }],
      },
    ]);
    expect(messages[0].parts).toEqual([
      { type: "file", mediaType: "image/png", url: large },
    ]);
  });
  it("restores the actual model file/data shape as a UI file/url part", () => {
    const messages = transcriptToUIMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "Image prompt" },
          { type: "file", mediaType: "image/png", data: image },
        ],
      },
    ]);
    expect(messages[0].parts).toEqual([
      { type: "text", text: "Image prompt" },
      { type: "file", mediaType: "image/png", url: image },
    ]);
  });
  it.each([
    { mediaType: "image/png", data: "https://example.invalid/private.png" },
    { mediaType: "image/jpeg", data: image },
    { mediaType: "image/png", data: "data:image/png;base64,%%%" },
    { mediaType: "image/png", data: { 0: 1, 1: 2 } },
    {
      // Past the ceiling any client policy may admit.
      mediaType: "image/png",
      data: "data:image/png;base64," + "AAAA".repeat(1_100_000),
    },
  ])("refuses unqualified stored image representations %#", (part) => {
    const messages = transcriptToUIMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "Image prompt" },
          { type: "file", ...part },
        ],
      },
    ]);
    expect(messages[0].parts).toEqual([{ type: "text", text: "Image prompt" }]);
  });
});

describe("buildRawToolResultOverrides", () => {
  const rawResult = {
    content: [{ type: "text", text: "Showing card Visa" }],
    structuredContent: { card: "Visa" },
    _meta: { ui: { resourceUri: "ui://repro/card.html" } },
  };
  const modelCopy = {
    type: "json",
    value: { content: [{ type: "text", text: "Showing card Visa" }] },
  };
  const transcriptWith = (toolResult: Record<string, unknown>) => [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-card",
          toolName: "show_card",
          args: { name: "Visa" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-card",
          toolName: "show_card",
          ...toolResult,
        },
      ],
    },
  ];

  it("gives a reopened App its raw result and leaves the model copy alone", () => {
    const transcript = transcriptWith({ output: modelCopy, result: rawResult });

    expect(buildRawToolResultOverrides(transcript)).toEqual({
      "call-card": { toolOutput: rawResult },
    });
    const toolPart = transcriptToUIMessages(transcript)[0].parts[0] as {
      output: unknown;
    };
    expect(toolPart.output).toEqual(modelCopy);
  });

  it("unwraps an older result saved only as output", () => {
    const legacyOutput = { type: "json", value: rawResult };

    expect(
      buildRawToolResultOverrides(transcriptWith({ output: legacyOutput })),
    ).toEqual({ "call-card": { toolOutput: rawResult } });
  });

  it("adds nothing for a failed call or a call with no result", () => {
    const failed = transcriptWith({
      output: { type: "error-text", value: "boom" },
      result: rawResult,
    });

    expect(buildRawToolResultOverrides(failed)).toEqual({});
    expect(buildRawToolResultOverrides(failed.slice(0, 1))).toEqual({});
  });
});
