import { describe, expect, it, vi } from "vitest";
import type { JSONValue, ModelMessage } from "ai";
import {
  MCP_DIRECT_IMAGE_MAX_BYTES,
  MCP_IMAGE_MAX_TOTAL_BYTES,
} from "@mcpjam/sdk";
import {
  createLinkedResourceServerIdResolver,
  convertToMcpjamModelMessages,
  mapMcpImageToolOutputs,
} from "../mcp-tool-result-model-output.js";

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

  const messagesForResult = (result: JSONValue): ModelMessage[] => [
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "qa_return_image_tool_result",
          output: { type: "json", value: result },
        },
      ],
    },
  ];

  it("maps direct MCP image tool outputs to model-visible media output when enabled", async () => {
    await expect(mapMcpImageToolOutputs(toolMessages)).resolves.toEqual([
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

  it("omits a direct image that exceeds the byte limit", async () => {
    const data = Buffer.alloc(MCP_DIRECT_IMAGE_MAX_BYTES + 1).toString("base64");
    const mapped = await mapMcpImageToolOutputs(
      messagesForResult({
        content: [{ type: "image", data, mimeType: "image/png" }],
      }),
    );

    expect(JSON.stringify(mapped)).toContain("image/png exceeds 10 MB limit");
    expect(JSON.stringify(mapped)).not.toContain(data);
  });

  it("omits an image when aggregate decoded bytes exceed the limit", async () => {
    const bytesPerImage = Math.floor(MCP_IMAGE_MAX_TOTAL_BYTES / 3) + 1;
    const data = Buffer.alloc(bytesPerImage).toString("base64");
    const mapped = await mapMcpImageToolOutputs(
      messagesForResult({
        content: Array.from({ length: 3 }, () => ({
          type: "image",
          data,
          mimeType: "image/png",
        })),
      }),
    );
    const output = JSON.stringify(mapped);

    expect(output).toContain("total image bytes exceed 25 MB limit");
    expect(output.match(/\"type\":\"file\"/g)).toHaveLength(2);
  });

  it("keeps an explicit structured-content profile rule for image results", async () => {
    const result = {
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
      structuredContent: { receiptId: "receipt-123" },
    };
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "qa_return_image_receipt",
            output: { type: "json", value: result },
          },
        ],
      },
    ];
    const mapped = await mapMcpImageToolOutputs(
      messages,
      { modelVisibleMcpToolResults: { structuredContent: "preferred" } },
    );

    expect(mapped[0]).toMatchObject({
      role: "tool",
      content: [
        {
          type: "tool-result",
          output: { type: "text", value: '{"receiptId":"receipt-123"}' },
        },
      ],
    });
  });

  it("omits direct MCP image tool outputs when disabled", async () => {
    await expect(
      mapMcpImageToolOutputs(toolMessages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = (await mapMcpImageToolOutputs(messages)) as any[];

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

    const mapped = await mapMcpImageToolOutputs(messages, {});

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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {});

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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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
      result: imageResult,
    });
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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

    const mapped = await mapMcpImageToolOutputs(messages, {});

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

    const mapped = await mapMcpImageToolOutputs(messages, {});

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

    const mapped = await mapMcpImageToolOutputs(messages, {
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

  it("resolves linked MCP image resources after UI-message conversion", async () => {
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
      }
    );

    expect(mapped).toEqual([
      {
        role: "assistant",
        content: [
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
    expect(readLinkedResource).toHaveBeenCalledWith({
      serverId: "srv-1",
      uri: "mcp://images/one",
      options: undefined,
    });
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
  const rawWithProtocolMetadata = {
    ...raw,
    content: [
      {
        type: "text",
        text: "VIS-CONTENT",
        _meta: { token: "VIS-BLOCK-META" },
      },
      {
        type: "resource",
        _meta: { token: "VIS-RESOURCE-BLOCK-META" },
        resource: {
          uri: "file://receipt",
          text: "VIS-RESOURCE-TEXT",
          _meta: { token: "VIS-RESOURCE-META" },
        },
      },
    ],
  };
  const history = (result: unknown = raw): ModelMessage[] =>
    [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "probe",
            output: {
              type: "json",
              value: { type: "json", value: result },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];

  it("replays an earlier result the way the first turn saw it", async () => {
    const mapped = (await mapMcpImageToolOutputs(history(), {
      modelVisibleMcpToolResults: { structuredContent: "fallback" },
    })) as any[];
    expect(mapped[0].content[0].output).toEqual({
      type: "text",
      value: "VIS-CONTENT",
    });
    expect(JSON.stringify(mapped[0].content[0].output)).not.toContain("VIS-META");
  });

  it("strips protocol metadata without a rule and preserves structured data", async () => {
    const original = structuredClone(rawWithProtocolMetadata);
    const messages = history(rawWithProtocolMetadata);
    const mapped = (await mapMcpImageToolOutputs(messages, {})) as any[];
    expect(mapped[0].content[0].output).toEqual({
      type: "json",
      value: {
        type: "json",
        value: {
          content: [
            { type: "text", text: "VIS-CONTENT" },
            {
              type: "resource",
              resource: { uri: "file://receipt", text: "VIS-RESOURCE-TEXT" },
            },
          ],
          structuredContent: raw.structuredContent,
        },
      },
    });
    const output = JSON.stringify(mapped[0].content[0].output);
    expect(output).not.toContain("VIS-META");
    expect(output).not.toContain("VIS-BLOCK-META");
    expect(output).not.toContain("VIS-RESOURCE-BLOCK-META");
    expect(output).not.toContain("VIS-RESOURCE-META");
    expect(mapped[0].content[0].output.value.value.structuredContent).toEqual(
      raw.structuredContent,
    );
    expect(rawWithProtocolMetadata).toEqual(original);
    expect(JSON.stringify(messages)).toContain("VIS-META");
  });
});
