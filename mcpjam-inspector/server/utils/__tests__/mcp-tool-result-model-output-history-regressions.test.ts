import { describe, expect, it } from "vitest";
import type { JSONValue, ModelMessage } from "ai";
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
      modelVisibleMcpToolResults: { structuredContent: "fallback" },
    });
    expect(JSON.stringify(mapped[0])).toContain("VIS-CONTENT");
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
