import { describe, expect, it } from "vitest";
import { streamText, type JSONValue, type ModelMessage } from "ai";
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import {
  MCP_DIRECT_IMAGE_MAX_BYTES,
  MCP_IMAGE_MAX_TOTAL_BYTES,
} from "@mcpjam/sdk";
import { mapMcpImageToolOutputs } from "../mcp-tool-result-model-output.js";
import { mapMcpImageToolOutputsForTest } from "./mcp-tool-result-model-output.test-utils.js";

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

const safeDepthOutput = {
  type: "text",
  value: "[tool result omitted: nesting limit exceeded]",
};

async function serializeModelRequest(messages: ModelMessage[]): Promise<unknown> {
  let prompt: unknown;
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const model = new MockLanguageModelV3({
    doStream: async (options) => {
      prompt = options.prompt;
      const chunks: LanguageModelV3StreamPart[] = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "depth" },
        { type: "text-delta", id: "depth", delta: "ok" },
        { type: "text-end", id: "depth" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage,
        },
      ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  await streamText({ model, messages }).text;
  return prompt;
}

function withToolCall(messages: ModelMessage[]): ModelMessage[] {
  return [
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: "qa_return_image_tool_result",
          input: {},
        },
      ],
    },
    ...messages,
  ];
}

function nestOutput(value: JSONValue, depth: number): JSONValue {
  let output = value;
  for (let index = 0; index < depth; index += 1) {
    output = { type: "json", value: output };
  }
  return output;
}

function messagesForOutputAndResult(
  output:
    | { type: "json"; value: JSONValue }
    | { type: "text"; value: string },
  result: JSONValue,
): ModelMessage[] {
  return [
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "qa_return_image_tool_result",
          output,
          result,
        },
      ],
    },
  ];
}

describe("saved MCP tool-result model output regressions", () => {
  it("omits a direct image that exceeds the byte limit", async () => {
    const data = Buffer.alloc(MCP_DIRECT_IMAGE_MAX_BYTES + 1).toString("base64");
    const mapped = await mapMcpImageToolOutputsForTest(
      messagesForResult({ content: [{ type: "image", data, mimeType: "image/png" }] }),
    );
    expect(JSON.stringify(mapped)).toContain("image/png exceeds 10 MB limit");
    expect(JSON.stringify(mapped)).not.toContain(data);
  });

  it("enforces the aggregate decoded image byte limit", async () => {
    const data = Buffer.alloc(Math.floor(MCP_IMAGE_MAX_TOTAL_BYTES / 3) + 1).toString("base64");
    const mapped = await mapMcpImageToolOutputsForTest(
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

  it("preserves explicit structured-content projection for image results", async () => {
    const mapped = await mapMcpImageToolOutputsForTest(
      messagesForResult({
        content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
        structuredContent: { receiptId: "receipt-123" },
      }),
      { modelVisibleMcpToolResults: { structuredContent: "preferred" } },
    );
    expect(mapped[0]).toMatchObject({
      role: "tool",
      content: [
        { type: "tool-result", output: { type: "text", value: '{"receiptId":"receipt-123"}' } },
      ],
    });
  });

  it("preserves explicit visibility for a modern App with a legacy template", async () => {
    const mapped = await mapMcpImageToolOutputsForTest(
      messagesForResult({
        content: [{ type: "text", text: "PUBLIC_APP_TEXT" }],
        structuredContent: { receipt: "PUBLIC_APP_RECEIPT" },
        _meta: { private: "PRIVATE_APP_PROTOCOL_METADATA" },
      }),
      {
        modelVisibleMcpToolResults: { structuredContent: "preferred" },
        resolveToolMetadata: ({ serverId, toolName }) => {
          expect(serverId).toBe("test-server");
          expect(toolName).toBe("qa_return_image_tool_result");
          return {
            ui: { resourceUri: "ui://modern-app" },
            "openai/outputTemplate": "ui://modern-app",
          };
        },
      },
    );
    const output = JSON.stringify(mapped);
    expect(output).not.toContain("PUBLIC_APP_TEXT");
    expect(output).toContain("PUBLIC_APP_RECEIPT");
    expect(output).not.toContain("PRIVATE_APP_PROTOCOL_METADATA");
  });

  it("leaves MCP-shaped JSON untouched without trusted origin metadata", async () => {
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "ordinary-call",
            toolName: "ordinary-tool",
            output: {
              type: "json",
              value: {
                content: [{ type: "text", text: "application data", _meta: { owner: "app" } }],
                structuredContent: { receipt: "application receipt" },
                _meta: { owner: "application" },
              },
            },
          },
        ],
      },
    ];

    await expect(mapMcpImageToolOutputs(messages)).resolves.toEqual(messages);
  });

  it("projects the envelope boundary and omits over-depth attributed wrappers", async () => {
    const raw = {
      content: [{ type: "text", text: "PUBLIC_BOUNDARY_TEXT" }],
      _meta: { secret: "PRIVATE_BOUNDARY_META" },
    };
    const atLimit = await mapMcpImageToolOutputsForTest(
      messagesForResult(nestOutput(raw, 4)),
    );
    const pastLimit = await mapMcpImageToolOutputsForTest(
      messagesForResult(nestOutput(raw, 5)),
    );
    expect(JSON.stringify(atLimit)).toContain("PUBLIC_BOUNDARY_TEXT");
    expect(JSON.stringify(atLimit)).not.toContain("PRIVATE_BOUNDARY_META");
    expect(pastLimit[0]).toMatchObject({
      content: [{
        output: {
          type: "text",
          value: "[tool result omitted: nesting limit exceeded]",
        },
      }],
    });
    expect(JSON.stringify(pastLimit)).not.toContain("PRIVATE_BOUNDARY_META");
  });

  it("scrubs bounded result wrappers and omits over-depth result siblings", async () => {
    const raw = {
      content: [{ type: "text", text: "PUBLIC_RESULT_TEXT" }],
      structuredContent: { secret: "PUBLIC_RESULT_STRUCTURED" },
      _meta: { secret: "PRIVATE_RESULT_META" },
    };
    const boundedOwnerInput = messagesForOutputAndResult(
      { type: "text", value: "PUBLIC_OUTPUT" },
      nestOutput(raw, 4),
    );
    const boundedSnapshot = structuredClone(boundedOwnerInput);
    const bounded = await mapMcpImageToolOutputsForTest(boundedOwnerInput);
    const bothBoundedOwnerInput = messagesForOutputAndResult(
      { type: "json", value: nestOutput(raw, 4) },
      nestOutput(raw, 4),
    );
    const bothBoundedSnapshot = structuredClone(bothBoundedOwnerInput);
    const bothBounded = await mapMcpImageToolOutputsForTest(
      bothBoundedOwnerInput,
    );
    const overDepthOwnerInput = messagesForOutputAndResult(
      { type: "json", value: nestOutput(raw, 4) },
      nestOutput(raw, 6),
    );
    const overDepthSnapshot = structuredClone(overDepthOwnerInput);
    const overDepth = await mapMcpImageToolOutputsForTest(overDepthOwnerInput);
    const outputOverDepthOwnerInput = messagesForOutputAndResult(
      { type: "json", value: nestOutput(raw, 5) },
      nestOutput(raw, 4),
    );
    const outputOverDepthSnapshot = structuredClone(outputOverDepthOwnerInput);
    const outputOverDepth = await mapMcpImageToolOutputsForTest(
      outputOverDepthOwnerInput,
    );
    const bothOverDepthOwnerInput = messagesForOutputAndResult(
      { type: "json", value: nestOutput(raw, 5) },
      nestOutput(raw, 6),
    );
    const bothOverDepthSnapshot = structuredClone(bothOverDepthOwnerInput);
    const bothOverDepth = await mapMcpImageToolOutputsForTest(
      bothOverDepthOwnerInput,
    );

    expect(JSON.stringify(bounded)).toContain("PUBLIC_OUTPUT");
    expect(JSON.stringify(bounded)).not.toContain("PUBLIC_RESULT_STRUCTURED");
    expect(JSON.stringify(bounded)).not.toContain("PRIVATE_RESULT_META");
    expect(boundedOwnerInput).toEqual(boundedSnapshot);
    expect(JSON.stringify(bothBounded)).toContain("PUBLIC_RESULT_TEXT");
    expect(JSON.stringify(bothBounded)).toContain("PUBLIC_RESULT_STRUCTURED");
    expect(JSON.stringify(bothBounded)).not.toContain("PRIVATE_RESULT_META");
    expect(bothBoundedOwnerInput).toEqual(bothBoundedSnapshot);
    expect(overDepth[0].content[0]).toMatchObject({ output: safeDepthOutput });
    expect(overDepth[0].content[0]).not.toHaveProperty("result");
    expect(JSON.stringify(overDepth)).not.toContain("PUBLIC_RESULT_STRUCTURED");
    expect(JSON.stringify(overDepth)).not.toContain("PRIVATE_RESULT_META");
    expect(overDepthOwnerInput).toEqual(overDepthSnapshot);
    expect(outputOverDepth[0].content[0]).toMatchObject({
      output: safeDepthOutput,
    });
    expect(outputOverDepth[0].content[0]).not.toHaveProperty("result");
    expect(JSON.stringify(outputOverDepth)).not.toContain("PUBLIC_RESULT_STRUCTURED");
    expect(JSON.stringify(outputOverDepth)).not.toContain("PRIVATE_RESULT_META");
    expect(outputOverDepthOwnerInput).toEqual(outputOverDepthSnapshot);
    expect(bothOverDepth[0].content[0]).toMatchObject({
      output: safeDepthOutput,
    });
    expect(bothOverDepth[0].content[0]).not.toHaveProperty("result");
    expect(JSON.stringify(bothOverDepth)).not.toContain("PUBLIC_RESULT_STRUCTURED");
    expect(JSON.stringify(bothOverDepth)).not.toContain("PRIVATE_RESULT_META");
    expect(bothOverDepthOwnerInput).toEqual(bothOverDepthSnapshot);

    for (const messages of [overDepth, outputOverDepth, bothOverDepth]) {
      const serializedPrompt = JSON.stringify(
        await serializeModelRequest(withToolCall(messages)),
      );
      expect(serializedPrompt).toContain(safeDepthOutput.value);
      expect(serializedPrompt).not.toContain("PUBLIC_RESULT_STRUCTURED");
      expect(serializedPrompt).not.toContain("PRIVATE_RESULT_META");
    }
  });

  it("keeps deeply wrapped ordinary application JSON without MCP attribution", async () => {
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [{
          type: "tool-result",
          toolCallId: "ordinary-call",
          toolName: "ordinary-tool",
          output: nestOutput({ application: "ordinary JSON" }, 6),
        }],
      },
    ];
    await expect(mapMcpImageToolOutputs(messages)).resolves.toEqual(messages);
  });

  it("retains attributed JSON envelopes for ordinary objects and scalars", async () => {
    const values: JSONValue[] = [
      { application: "ordinary JSON" },
      "ordinary scalar",
    ];

    for (const value of values) {
      const mapped = await mapMcpImageToolOutputsForTest(
        messagesForResult(value),
      );
      expect(mapped[0].content[0]).toMatchObject({
        output: { type: "json", value },
      });
    }
  });

  it("replays an earlier result under the host's client rule", async () => {
    const raw = {
      content: [{ type: "text", text: "VIS-CONTENT" }],
      structuredContent: { token: "VIS-STRUCTURED" },
      _meta: { token: "VIS-META" },
    };
    const history: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "probe",
            output: { type: "json", value: { type: "json", value: raw } },
          },
        ],
      },
    ];
    const mapped = await mapMcpImageToolOutputsForTest(history, {
      modelVisibleMcpToolResults: { directCall: "opencode" },
    });
    expect(JSON.stringify(mapped[0])).toContain("VIS-CONTENT");
    expect(JSON.stringify(mapped[0])).not.toContain("VIS-STRUCTURED");
    expect(JSON.stringify(mapped[0])).not.toContain("VIS-META");
  });

  it("strips MCP protocol metadata while retaining public structured data", async () => {
    const raw = {
      content: [
        { type: "text", text: "VIS-CONTENT", _meta: { token: "VIS-BLOCK-META" } },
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
      structuredContent: {
        token: "VIS-STRUCTURED",
        _meta: { token: "VIS-USER-STRUCTURED-META" },
      },
      _meta: { token: "VIS-META" },
    };
    const original = structuredClone(raw);
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "probe",
            output: { type: "json", value: { type: "json", value: raw } },
          },
        ],
      },
    ];
    const mapped = await mapMcpImageToolOutputsForTest(messages);
    const output = JSON.stringify(mapped[0]);
    expect(output).toContain("VIS-STRUCTURED");
    expect(output).not.toContain("VIS-META");
    expect(output).not.toContain("VIS-BLOCK-META");
    expect(output).not.toContain("VIS-RESOURCE-BLOCK-META");
    expect(output).not.toContain("VIS-RESOURCE-META");
    expect(raw).toEqual(original);
  });
});
