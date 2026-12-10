import { describe, expect, it } from "vitest";
import {
  createContextCompactionRecord,
  findLatestRecord,
  findLatestUsage,
} from "@mcpjam/sdk/internal/context-compaction";
import { findMalformedHistory } from "../client-history-shape";
import { convertToMcpjamModelMessages } from "../mcp-tool-result-model-output";

const user = (parts: unknown) => ({ id: "u", role: "user", parts });
const assistant = (parts: unknown) => ({ id: "a", role: "assistant", parts });
const text = { type: "text", text: "hi" };
const png = "data:image/png;base64,iVBORw0KGgo=";
const mention = {
  type: "data-plugin-mention",
  data: {
    serverId: "owned",
    toolName: "mentions",
    item: { type: "resource_link", uri: "fixture://bolt", name: "Bolt" },
  },
};
const pluginText = {
  type: "data-plugin-message-text",
  data: { title: "Draft", text: "hi" },
};

describe("findMalformedHistory", () => {
  it.each([
    {
      name: "a message from before UI parts",
      messages: [{ id: "u", role: "user", content: "hi" }],
      expected: { messageIndex: 0, problem: "parts_missing" },
    },
    {
      name: "a non-object message",
      messages: [user([text]), null],
      expected: { messageIndex: 1, problem: "message_not_object" },
    },
    {
      name: "a null part",
      messages: [user([null, text])],
      expected: { messageIndex: 0, partIndex: 0, problem: "part_not_object" },
    },
    {
      name: "a part without a type",
      messages: [user([text, { text: "hi" }])],
      expected: { messageIndex: 0, partIndex: 1, problem: "part_type_missing" },
    },
    {
      name: "a system part without a type, before a later user message",
      messages: [
        { id: "s", role: "system", parts: [{ text: "hi" }] },
        user([text]),
        assistant([text]),
        user([text]),
      ],
      expected: { messageIndex: 0, partIndex: 0, problem: "part_type_missing" },
    },
    {
      name: "a file part with a relative url",
      messages: [
        user([{ type: "file", mediaType: "image/png", url: "/a.png" }]),
      ],
      expected: { messageIndex: 0, partIndex: 0, problem: "file_url_invalid" },
    },
    {
      name: "an assistant file part with a relative url",
      messages: [
        user([text]),
        assistant([{ type: "file", mediaType: "image/png", url: "/a.png" }]),
      ],
      expected: { messageIndex: 1, partIndex: 0, problem: "file_url_invalid" },
    },
    {
      name: "a file part with no url",
      messages: [user([{ type: "file", mediaType: "image/png" }])],
      expected: { messageIndex: 0, partIndex: 0, problem: "file_url_invalid" },
    },
    {
      name: "an assistant reasoning file with raw base64",
      messages: [
        user([text]),
        assistant([
          { type: "reasoning-file", mediaType: "image/png", url: "iVBORw0K" },
        ]),
      ],
      expected: { messageIndex: 1, partIndex: 0, problem: "file_url_invalid" },
    },
  ])(
    "names $name, which conversion cannot read",
    async ({ messages, expected }) => {
      expect(findMalformedHistory(messages)).toEqual(expected);
      await expect(
        convertToMcpjamModelMessages(messages as never),
      ).rejects.toBeInstanceOf(TypeError);
    },
  );

  it.each([
    {
      name: "a tool-role message",
      messages: [user([text]), { id: "t", role: "tool", parts: [text] }],
      expected: { messageIndex: 1, problem: "message_role_invalid" },
    },
    {
      name: "a message without a role",
      messages: [{ id: "u", parts: [text] }],
      expected: { messageIndex: 0, problem: "message_role_invalid" },
    },
    {
      name: "a plugin mention without data",
      messages: [user([text, { type: "data-plugin-mention" }])],
      expected: {
        messageIndex: 0,
        partIndex: 1,
        problem: "plugin_data_invalid",
      },
    },
    {
      name: "a plugin mention over the 256 KiB model-text limit",
      messages: [
        user([
          {
            ...mention,
            data: {
              ...mention.data,
              item: { ...mention.data.item, description: "x".repeat(300_000) },
            },
          },
        ]),
      ],
      expected: {
        messageIndex: 0,
        partIndex: 0,
        problem: "plugin_data_invalid",
      },
    },
    {
      name: "a plugin message text without a title",
      messages: [
        user([{ type: "data-plugin-message-text", data: { text: "hi" } }]),
      ],
      expected: {
        messageIndex: 0,
        partIndex: 0,
        problem: "plugin_data_invalid",
      },
    },
  ])(
    "names $name, which conversion rejects",
    async ({ messages, expected }) => {
      expect(findMalformedHistory(messages)).toEqual(expected);
      await expect(
        convertToMcpjamModelMessages(messages as never),
      ).rejects.toThrow();
    },
  );

  it.each([
    { name: "a user text part without text", part: { type: "text" } },
    {
      name: "an assistant text part with a number",
      part: { type: "text", text: 42 },
      role: "assistant",
    },
  ])(
    "names $name, which conversion would forward to the model",
    async ({ part, role }) => {
      const messages = [
        user([text]),
        { id: "m", role: role ?? "user", parts: [part] },
      ];
      expect(findMalformedHistory(messages)).toEqual({
        messageIndex: 1,
        partIndex: 0,
        problem: "text_invalid",
      });
      expect(
        JSON.stringify(await convertToMcpjamModelMessages(messages as never)),
      ).toContain(JSON.stringify(part));
    },
  );

  it("accepts a history conversion can read", async () => {
    const messages = [
      // The system branch keeps only text parts and reads nothing else of them.
      {
        id: "s",
        role: "system",
        parts: [
          text,
          { type: "file", mediaType: "image/png", url: "/a.png" },
          { type: "data-plugin-mention" },
        ],
      },
      user([text, { type: "file", mediaType: "image/png", url: png }]),
      assistant([
        text,
        {
          type: "dynamic-tool",
          toolName: "list",
          toolCallId: "c1",
          state: "output-available",
          input: {},
          output: { content: [] },
        },
        { type: "data-unknown", data: { anything: true } },
        { type: "constructor" },
      ]),
      user([
        text,
        mention,
        pluginText,
        // The user branch does not read reasoning files.
        { type: "reasoning-file", mediaType: "image/png", url: "iVBORw0K" },
        {
          type: "file",
          mediaType: "application/pdf",
          url: "not a url",
          providerReference: { kind: "stored", id: "f1" },
        },
      ]),
    ];

    expect(findMalformedHistory(messages)).toBeNull();
    await expect(
      convertToMcpjamModelMessages(messages as never),
    ).resolves.toBeInstanceOf(Array);
  });
});

describe("context compaction history metadata", () => {
  it("round-trips compaction records and usage into model history", async () => {
    const record = await createContextCompactionRecord(
      [{ role: "user", content: [{ type: "text", text: "Earlier question" }] }],
      "The user asked about a prior question.",
      1,
    );
    const usage = { inputTokens: 850, outputTokens: 20 };
    const messages = [
      user([text]),
      {
        ...assistant([text]),
        metadata: { mcpjam: { compaction: record, usage } },
      },
    ];

    const converted = await convertToMcpjamModelMessages(messages as never);

    expect(converted[1]).toMatchObject({
      content: [
        {
          providerOptions: {
            mcpjam: { compaction: record, usage },
          },
        },
      ],
    });
  });

  it("restores metadata after tool history expands and survives a saved reload", async () => {
    const record = await createContextCompactionRecord(
      [{ role: "user", content: [text] }],
      "The user asked about an earlier question.",
      1,
    );
    const usage = { inputTokens: 850, outputTokens: 20 };
    const messages = [
      user([text]),
      {
        ...assistant([
          {
            type: "dynamic-tool",
            toolName: "list",
            toolCallId: "call-1",
            state: "output-available",
            input: {},
            output: { content: [] },
          },
        ]),
        id: "assistant-tool",
      },
      {
        ...assistant([text]),
        id: "assistant-final",
        metadata: { mcpjam: { compaction: record, usage } },
      },
    ];
    const savedReloadedMessages = JSON.parse(JSON.stringify(messages));

    const converted = await convertToMcpjamModelMessages(
      savedReloadedMessages as never,
    );

    expect(converted.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(converted[3]).toMatchObject({
      content: [
        { providerOptions: { mcpjam: { compaction: record, usage } } },
      ],
    });
    expect(await findLatestRecord(converted)).toEqual(record);
    expect(findLatestUsage(converted)).toEqual(usage);
    expect(JSON.stringify(converted)).not.toContain(
      "__mcpjam_context_compaction_",
    );
  });
});
