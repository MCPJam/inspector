import { describe, expect, it, vi } from "vitest";
import { convertToModelMessages, type ModelMessage } from "ai";
import { createContextCompactionRecord } from "@mcpjam/sdk/internal/context-compaction";
import {
  createLinkedResourceServerIdResolver,
  convertToMcpjamModelMessages,
} from "../mcp-tool-result-model-output.js";
import { mapMcpImageToolOutputsForTest } from "./mcp-tool-result-model-output.test-utils.js";

describe("mapMcpImageToolOutputs", () => {
  const imageResult = {
    content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
  };

  const toolMessages = [
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "qa_return_image_tool_result",
          output: {
            type: "json",
            value: imageResult,
          },
        },
      ],
    },
  ] as unknown as ModelMessage[];

  it("maps direct MCP image tool outputs to model-visible media output when enabled", async () => {
    await expect(mapMcpImageToolOutputsForTest(toolMessages)).resolves.toEqual([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "content",
              value: [
                {
                  type: "file",
                  mediaType: "image/png",
                  data: { type: "data", data: "aGVsbG8=" },
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  it("omits direct MCP image tool outputs when disabled", async () => {
    await expect(
      mapMcpImageToolOutputsForTest(toolMessages, {
        modelVisibleMcpToolResults: {
          directContent: { image: false },
        },
      })
    ).resolves.toEqual([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "content",
              value: [
                {
                  type: "text",
                  text: "[image omitted: direct image policy disabled]",
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  it("strips internal MCPJam provider metadata even when image mapping is disabled", async () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            input: {},
            providerOptions: {
              mcpjam: { serverId: "srv-1" },
              keepme: { value: true },
            },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "json",
              value: imageResult,
            },
            providerOptions: {
              mcpjam: { serverId: "srv-1" },
              keepme: { value: true },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      modelVisibleMcpToolResults: {
        directContent: { image: false },
        embeddedResources: { blob: { image: false } },
        linkedResources: { blob: { image: false } },
      },
    });

    expect((mapped[0] as any).content[0].providerOptions).toEqual({
      keepme: { value: true },
    });
    expect((mapped[1] as any).content[0].providerOptions).toEqual({
      keepme: { value: true },
    });
    expect((mapped[1] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "text",
          text: "[image omitted: direct image policy disabled]",
        },
      ],
    });
  });

  it("keeps history provenance marks while stripping internal metadata (MJ-009)", async () => {
    const marks = { provenance: "client", callProvenance: "client" };
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "reply",
            providerOptions: {
              mcpjam: { provenance: "client", textSig: "mjpv1.x" },
            },
          },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "list_issues",
            input: {},
            providerOptions: { mcpjam: { serverId: "srv-1", ...marks } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "list_issues",
            output: { type: "json", value: { ok: true } },
            providerOptions: {
              mcpjam: { serverId: "srv-1", ...marks },
              keepme: { value: true },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = (await mapMcpImageToolOutputsForTest(messages)) as any[];

    expect(mapped[0].content[0].providerOptions).toEqual({
      mcpjam: { provenance: "client" },
    });
    expect(mapped[0].content[1].providerOptions).toEqual({ mcpjam: marks });
    expect(mapped[1].content[0].providerOptions).toEqual({
      keepme: { value: true },
      mcpjam: marks,
    });
  });

  it("maps embedded MCP image resources to model-visible media output", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_embedded_image_resource",
            output: {
              type: "json",
              value: {
                content: [
                  {
                    type: "resource",
                    resource: {
                      uri: "mcp://images/one",
                      blob: "aGVsbG8=",
                      mimeType: "image/png",
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {});

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
  });

  it("resolves linked MCP image resources from JSON history with serverId", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_linked_image_resource",
            serverId: "srv-1",
            output: {
              type: "json",
              value: {
                content: [
                  {
                    type: "resource_link",
                    uri: "mcp://images/one",
                    name: "one.png",
                    mimeType: "image/png",
                  },
                ],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const readLinkedResource = vi.fn(
      async ({
        uri,
      }: {
        serverId: string;
        uri: string;
        options?: { abortSignal?: AbortSignal };
      }) => ({
        contents: [{ uri, blob: "aGVsbG8=", mimeType: "image/png" }],
      })
    );

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      readLinkedResource,
    });

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
    expect(readLinkedResource).toHaveBeenCalledWith({
      serverId: "srv-1",
      uri: "mcp://images/one",
      options: undefined,
    });
  });

  it("resolves linked MCP image resources when only the tool call has server metadata", async () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "qa_return_linked_image_resource",
            input: {},
            providerOptions: { mcpjam: { serverId: "srv-1" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_linked_image_resource",
            output: {
              type: "json",
              value: {
                content: [
                  {
                    type: "resource_link",
                    uri: "mcp://images/one",
                    name: "one.png",
                    mimeType: "image/png",
                  },
                ],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const readLinkedResource = vi.fn(
      async ({
        uri,
      }: {
        serverId: string;
        uri: string;
        options?: { abortSignal?: AbortSignal };
      }) => ({
        contents: [{ uri, blob: "aGVsbG8=", mimeType: "image/png" }],
      })
    );

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      readLinkedResource,
    });

    expect((mapped[1] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
    expect(readLinkedResource).toHaveBeenCalledWith({
      serverId: "srv-1",
      uri: "mcp://images/one",
      options: undefined,
    });
    expect((mapped[0] as any).content[0].providerOptions).toBeUndefined();
  });

  it("unwraps nested JSON tool output before resolving linked MCP image resources", async () => {
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "playground-call-1",
            toolName: "qa_return_linked_image_resource",
            input: {},
            providerOptions: { mcpjam: { serverId: "qa-server" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "playground-call-1",
            toolName: "qa_return_linked_image_resource",
            output: {
              type: "json",
              value: {
                type: "json",
                value: {
                  content: [
                    {
                      mimeType: "image/png",
                      name: "Linked PNG resource",
                      type: "resource_link",
                      uri: "example://linked-image.png",
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const readLinkedResource = vi.fn(
      async ({
        uri,
      }: {
        serverId: string;
        uri: string;
        options?: { abortSignal?: AbortSignal };
      }) => ({
        contents: [{ uri, blob: "aGVsbG8=", mimeType: "image/png" }],
      })
    );

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      readLinkedResource,
    });

    expect((mapped[1] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
    expect(readLinkedResource).toHaveBeenCalledWith({
      serverId: "qa-server",
      uri: "example://linked-image.png",
      options: undefined,
    });
  });

  it("restores replayed model-visible image output wrapped as JSON", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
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
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {});

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
  });

  it("replays prior image media when every image source policy is enabled", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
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
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      modelVisibleMcpToolResults: {
        directContent: { image: true },
        embeddedResources: { blob: { enabled: true, image: true } },
        linkedResources: { blob: { enabled: true, image: true } },
      },
    });

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
  });

  it("omits sourceless replayed image media when any image source policy is disabled", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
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
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      modelVisibleMcpToolResults: {
        directContent: { image: false },
        embeddedResources: { blob: { enabled: true, image: true } },
        linkedResources: { blob: { enabled: true, image: true } },
      },
    });

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "text",
          text: "[image omitted: replayed image policy disabled]",
        },
      ],
    });
  });

  it("uses preserved raw MCP result to replay direct images when linked images are disabled", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "content",
              value: [
                {
                  type: "media",
                  data: "aGVsbG8=",
                  mediaType: "image/png",
                },
              ],
            },
            result: imageResult,
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      modelVisibleMcpToolResults: {
        directContent: { image: true },
        linkedResources: { blob: { enabled: true, image: false } },
      },
    });

    expect((mapped[0] as any).content[0]).toMatchObject({
      type: "tool-result",
      output: {
        type: "content",
        value: [
          {
            type: "file",
            mediaType: "image/png",
            data: { type: "data", data: "aGVsbG8=" },
          },
        ],
      },
    });
    expect((mapped[0] as any).content[0]).not.toHaveProperty("result");
  });

  it("uses preserved raw MCP result to omit direct images when direct images are disabled", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "content",
              value: [
                {
                  type: "media",
                  data: "aGVsbG8=",
                  mediaType: "image/png",
                },
              ],
            },
            result: imageResult,
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      modelVisibleMcpToolResults: {
        directContent: { image: false },
        embeddedResources: { blob: { enabled: true, image: true } },
        linkedResources: { blob: { enabled: true, image: true } },
      },
    });

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "text",
          text: "[image omitted: direct image policy disabled]",
        },
      ],
    });
  });

  it("validates replayed model-visible image output before restoring it", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "json",
              value: {
                type: "content",
                value: [
                  {
                    type: "media",
                    data: "AAAA=",
                    mediaType: "image/png",
                  },
                ],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {});

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "text",
          text: "[image omitted: invalid base64 data (image/png)]",
        },
      ],
    });
  });

  it("keeps unrelated content-shaped JSON tool outputs on the JSON path", async () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "returns_content_json",
            output: {
              type: "json",
              value: {
                type: "content",
                value: [{ type: "text", text: "plain user payload" }],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const mapped = await mapMcpImageToolOutputsForTest(messages, {});

    expect((mapped[0] as any).content[0].output).toEqual({
      type: "json",
      value: {
        type: "content",
        value: [{ type: "text", text: "plain user payload" }],
      },
    });
  });

  it("resolves no-metadata linked MCP image resources through the server-id resolver", async () => {
    const messages = [
      {
        role: "user",
        content: [{ type: "text", text: "Execute it" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Invoked `qa_return_linked_image_resource`",
          },
          {
            type: "tool-call",
            toolCallId: "playground-L6XNQZ9X4Swm2LUv",
            toolName: "qa_return_linked_image_resource",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "playground-L6XNQZ9X4Swm2LUv",
            toolName: "qa_return_linked_image_resource",
            output: {
              type: "json",
              value: {
                type: "json",
                value: {
                  content: [
                    {
                      mimeType: "image/png",
                      name: "Linked PNG resource",
                      type: "resource_link",
                      uri: "example://linked-image.png",
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

    const resolveLinkedResourceServerId = vi.fn(async () => "qa-server");
    const readLinkedResource = vi.fn(
      async ({
        uri,
      }: {
        serverId: string;
        uri: string;
        options?: { abortSignal?: AbortSignal };
      }) => ({
        contents: [{ uri, blob: "aGVsbG8=", mimeType: "image/png" }],
      })
    );

    const mapped = await mapMcpImageToolOutputsForTest(messages, {
      resolveLinkedResourceServerId,
      readLinkedResource,
    });

    expect((mapped[2] as any).content[0].output).toEqual({
      type: "content",
      value: [
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "aGVsbG8=" },
        },
      ],
    });
    expect(resolveLinkedResourceServerId).toHaveBeenCalledWith({
      toolCallId: "playground-L6XNQZ9X4Swm2LUv",
      toolName: "qa_return_linked_image_resource",
    });
    expect(readLinkedResource).toHaveBeenCalledWith({
      serverId: "qa-server",
      uri: "example://linked-image.png",
      options: undefined,
    });
  });

  it("only falls back to a linked-resource server id for unique selected tool names", async () => {
    const listTools = vi.fn(async (serverId: string) => ({
      tools:
        serverId === "srv-1"
          ? [{ name: "unique_tool" }, { name: "shared_tool" }]
          : [{ name: "shared_tool" }],
    }));
    const resolver = createLinkedResourceServerIdResolver({
      serverIds: ["srv-1", "srv-2"],
      listTools,
    });

    await expect(resolver({ toolName: "unique_tool" })).resolves.toBe("srv-1");
    await expect(
      resolver({ toolName: "shared_tool" })
    ).resolves.toBeUndefined();
  });

  it("does not read linked resources from browser history replay", async () => {
    const resolveLinkedResourceServerId = vi.fn(async () => "srv-1");
    const readLinkedResource = vi.fn(
      async ({
        uri,
      }: {
        serverId: string;
        uri: string;
        options?: { abortSignal?: AbortSignal };
      }) => ({
        contents: [{ uri, blob: "aGVsbG8=", mimeType: "image/png" }],
      })
    );

    const mapped = await convertToMcpjamModelMessages(
      [
        {
          id: "msg-1",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "call-1",
              toolName: "qa_return_linked_image_resource",
              state: "output-available",
              input: {},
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
              callProviderMetadata: {
                mcpjam: { serverId: "srv-1" },
              },
            },
          ],
        },
      ] as any,
      {
        readLinkedResource,
        resolveLinkedResourceServerId,
      }
    );

    expect(JSON.stringify(mapped)).not.toContain("aGVsbG8=");
    expect(resolveLinkedResourceServerId).not.toHaveBeenCalled();
    expect(readLinkedResource).not.toHaveBeenCalled();
  });

  it("preserves a leading step-start and digest when restoring compaction metadata", async () => {
    const uiMessages = [
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "text", text: "A response" },
        ],
      },
    ];
    const baseline = (await convertToModelMessages(uiMessages as any)) as ModelMessage[];
    const record = await createContextCompactionRecord(
      baseline,
      "Saved context",
      baseline.length,
    );
    const converted = await convertToMcpjamModelMessages(
      [
        {
          ...uiMessages[0],
          metadata: { mcpjam: { compaction: record } },
        },
      ] as any,
    );
    const stripProviderOptions = (messages: ModelMessage[]) =>
      messages.map(({ role, content }) => ({
        role,
        content: Array.isArray(content)
          ? content.map((part) =>
              Object.fromEntries(
                Object.entries(part).filter(([key]) => key !== "providerOptions"),
              ),
            )
          : content,
      }));

    expect(stripProviderOptions(converted)).toEqual(stripProviderOptions(baseline));
    await expect(
      createContextCompactionRecord(converted, "Saved context", converted.length),
    ).resolves.toMatchObject({ digest: record.digest });
    expect(converted).toHaveLength(baseline.length);
    expect(converted[0]?.content).toMatchObject([
      { providerOptions: { mcpjam: { compaction: record } } },
    ]);
  });

  it("restores direct MCP image output after UI-message conversion", async () => {
    const mapped = await convertToMcpjamModelMessages(
      [
        {
          id: "msg-1",
          role: "assistant",
          parts: [
            {
              type: "dynamic-tool",
              toolCallId: "call-1",
              toolName: "qa_return_image_tool_result",
              state: "output-available",
              input: {},
              output: {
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
          ],
        },
      ] as any,
      {}
    );

    expect(mapped).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            input: {},
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_tool_result",
            output: {
              type: "content",
              value: [
                {
                  type: "file",
                  mediaType: "image/png",
                  data: { type: "data", data: "aGVsbG8=" },
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  it("restores pre-resolved linked image output after UI-message conversion", async () => {
    const readLinkedResource = vi.fn();

    const mapped = await convertToMcpjamModelMessages(
      [
        {
          id: "msg-1",
          role: "assistant",
          parts: [
            {
              type: "text",
              text: "Invoked `qa_return_linked_image_resource`",
            },
            {
              type: "dynamic-tool",
              toolCallId: "call-1",
              toolName: "qa_return_linked_image_resource",
              state: "output-available",
              input: {},
              output: {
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
              type: "data-result",
              data: {
                content: [
                  {
                    type: "resource_link",
                    uri: "mcp://images/one",
                    mimeType: "image/png",
                  },
                ],
              },
            },
          ],
        },
      ] as any,
      {
        readLinkedResource,
      }
    );

    expect(mapped).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Invoked `qa_return_linked_image_resource`",
          },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "qa_return_linked_image_resource",
            input: {},
            providerExecuted: undefined,
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_linked_image_resource",
            output: {
              type: "content",
              value: [
                {
                  type: "file",
                  mediaType: "image/png",
                  data: { type: "data", data: "aGVsbG8=" },
                },
              ],
            },
          },
        ],
      },
    ]);
    expect(readLinkedResource).not.toHaveBeenCalled();
  });
});
describe("mapMcpImageToolOutputs — replay under the host's client rule (KES-1007)", () => {
  const raw = {
    content: [{ type: "text", text: "VIS-CONTENT" }],
    structuredContent: {
      token: "VIS-STRUCTURED",
      _meta: { token: "VIS-USER-STRUCTURED-META" },
    },
    _meta: { token: "VIS-META" },
  };
  const history = (): ModelMessage[] =>
    [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "probe",
            result: raw,
            output: {
              type: "json",
              value: { type: "json", value: raw },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

  it("replays an earlier result the way the first turn saw it", async () => {
    const mapped = (await mapMcpImageToolOutputsForTest(history(), {
      modelVisibleMcpToolResults: { structuredContent: "fallback" },
    })) as any[];
    expect(mapped[0].content[0].output).toEqual({
      type: "text",
      value: "VIS-CONTENT",
    });
    expect(JSON.stringify(mapped[0].content[0].output)).not.toContain("VIS-META");
  });

  it("strips protocol metadata without a rule and preserves structured data", async () => {
    const mapped = (await mapMcpImageToolOutputsForTest(history(), {})) as any[];
    const output = JSON.stringify(mapped[0].content[0].output);
    expect(output).toContain("VIS-CONTENT");
    expect(output).toContain("VIS-STRUCTURED");
    expect(output).toContain("VIS-USER-STRUCTURED-META");
    expect(output).not.toContain("VIS-META");
    expect(mapped[0].content[0]).not.toHaveProperty("result");
  });
});
