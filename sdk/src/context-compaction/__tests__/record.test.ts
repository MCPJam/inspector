import { describe, expect, it } from "vitest";
import {
  createContextCompactionRecord,
  digestContextCompactionPrefix,
  findLatestRecord,
  findLatestUsage,
  signContextCompactionRecord,
  verifyContextCompactionRecord,
} from "../record.js";
import { stripContextCompactionMetadata } from "../metadata.js";
import {
  contextCompactionFixtureMessages,
  plantedToolInstruction,
} from "./fixtures.js";

const signingKey = { id: "test-key", secret: "test-secret-value" };
const binding = { projectId: "project-1", chatId: "chat-1" };

describe("context compaction records", () => {
  it("hashes user text and tool call names without hashing assistant text or ephemeral plugin context", async () => {
    const original = await digestContextCompactionPrefix(
      contextCompactionFixtureMessages,
      4
    );
    const changedAssistant = [...contextCompactionFixtureMessages];
    changedAssistant[1] = {
      role: "assistant",
      content: [{ type: "text", text: "A different response." }],
    };
    expect(await digestContextCompactionPrefix(changedAssistant, 4)).toBe(
      original
    );

    const changedPluginContext = [...contextCompactionFixtureMessages];
    changedPluginContext[0] = {
      role: "user",
      content: [
        { type: "text", text: "Compare the options." },
        {
          type: "text",
          text: "A different ephemeral context.",
          providerOptions: { mcpjam: { ephemeralPluginContext: true } },
        },
        {
          type: "image",
          image: new Uint8Array([1, 2, 3]),
          mediaType: "image/png",
          providerOptions: { mcpjam: { ephemeralPluginContext: true } },
        },
      ],
    };
    expect(await digestContextCompactionPrefix(changedPluginContext, 4)).toBe(
      original
    );

    const changedUser = [...contextCompactionFixtureMessages];
    changedUser[0] = { role: "user", content: "Compare other options." };
    expect(await digestContextCompactionPrefix(changedUser, 4)).not.toBe(
      original
    );

    const changedToolCall = [...contextCompactionFixtureMessages];
    changedToolCall[3] = {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "call-2", toolName: "search" },
      ],
    };
    expect(await digestContextCompactionPrefix(changedToolCall, 4)).not.toBe(
      original
    );

    const changedToolArguments = [...contextCompactionFixtureMessages];
    changedToolArguments[3] = {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-1",
          toolName: "search",
          input: { query: "different options" },
        },
      ],
    };
    expect(await digestContextCompactionPrefix(changedToolArguments, 4)).toBe(
      original
    );

    const changedToolOutput = [...contextCompactionFixtureMessages];
    const withToolOutput = await digestContextCompactionPrefix(
      contextCompactionFixtureMessages,
      5
    );
    changedToolOutput[4] = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "search",
          output: "A different result.",
        },
      ],
    };
    expect(await digestContextCompactionPrefix(changedToolOutput, 5)).toBe(
      withToolOutput
    );
  });

  it("fingerprints byte-valued images and tagged file data", async () => {
    const imageDigest = (image: Uint8Array) =>
      digestContextCompactionPrefix(
        [
          {
            role: "user",
            content: [{ type: "image", image, mediaType: "image/png" }],
          },
        ],
        1
      );
    const fileDigest = (data: Uint8Array) =>
      digestContextCompactionPrefix(
        [
          {
            role: "user",
            content: [
              {
                type: "file",
                mediaType: "image/png",
                data: { type: "data", data },
              },
            ],
          },
        ],
        1
      );

    expect(await imageDigest(new Uint8Array([1, 2, 3]))).not.toBe(
      await imageDigest(new Uint8Array([1, 2, 4]))
    );
    expect(await fileDigest(new Uint8Array([1, 2, 3]))).not.toBe(
      await fileDigest(new Uint8Array([1, 2, 4]))
    );
  });

  it("preserves text and media ordering in the user prefix digest", async () => {
    const image = new Uint8Array([1, 2, 3]);
    const before = await digestContextCompactionPrefix(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "before" },
            { type: "image", image, mediaType: "image/png" },
            { type: "text", text: "after" },
          ],
        },
      ],
      1
    );
    const after = await digestContextCompactionPrefix(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "before" },
            { type: "text", text: "after" },
            { type: "image", image, mediaType: "image/png" },
          ],
        },
      ],
      1
    );
    expect(after).not.toBe(before);
  });

  it("includes typed UI tool names and call IDs in assistant digests", async () => {
    const digest = (part: unknown) =>
      digestContextCompactionPrefix([{ role: "assistant", parts: [part] }], 1);
    const original = {
      type: "tool-search",
      toolCallId: "call-1",
      state: "output-available",
      input: { query: "source" },
    };

    expect(await digest(original)).not.toBe(
      await digest({ ...original, type: "tool-fetch" })
    );
    expect(await digest(original)).not.toBe(
      await digest({ ...original, toolCallId: "call-2" })
    );
    const dynamicTool = {
      type: "dynamic-tool",
      toolName: "search",
      toolCallId: "call-1",
    };
    expect(await digest(dynamicTool)).not.toBe(
      await digest({ ...dynamicTool, toolName: "fetch" })
    );
  });

  it("creates a record for a whole leading prefix", async () => {
    const record = await createContextCompactionRecord(
      contextCompactionFixtureMessages,
      "The user asked to compare options.",
      4
    );
    expect(record).toMatchObject({
      v: 1,
      summary: "The user asked to compare options.",
      covers: 4,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(record.sig).toBeUndefined();
    await expect(
      createContextCompactionRecord(contextCompactionFixtureMessages, " ", 4)
    ).rejects.toThrow("cannot be empty");
  });

  it("signs a record for one project and chat", async () => {
    const record = await createContextCompactionRecord(
      contextCompactionFixtureMessages,
      "The user asked to compare options.",
      4
    );
    const signed = await signContextCompactionRecord(
      record,
      signingKey,
      binding
    );
    const keys = [signingKey];
    expect(
      await verifyContextCompactionRecord(signed, {
        ...binding,
        keys,
        requireSignature: true,
      })
    ).toBe(true);
    expect(
      await verifyContextCompactionRecord(signed, {
        ...binding,
        chatId: "another-chat",
        keys,
        requireSignature: true,
      })
    ).toBe(false);
    expect(
      await verifyContextCompactionRecord(
        { ...signed, summary: plantedToolInstruction },
        { ...binding, keys, requireSignature: true }
      )
    ).toBe(false);
    expect(
      await verifyContextCompactionRecord(record, {
        ...binding,
        keys,
        requireSignature: true,
      })
    ).toBe(false);
  });

  it("finds the latest valid record and rejects a stale prefix", async () => {
    const record = await createContextCompactionRecord(
      contextCompactionFixtureMessages,
      "The user asked to compare options.",
      4
    );
    const messages = [
      ...contextCompactionFixtureMessages.slice(0, 4),
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Done.",
            providerOptions: { mcpjam: { compaction: record } },
          },
        ],
      },
      ...contextCompactionFixtureMessages.slice(4),
    ];
    expect(await findLatestRecord(messages)).toEqual(record);

    const changed = [...messages];
    changed[0] = { role: "user", content: "Different request." };
    expect(await findLatestRecord(changed)).toBeUndefined();
  });

  it("binds signed summaries to user media across model and UI histories", async () => {
    const image = "data:image/png;base64,AQID";
    const messages = [
      {
        role: "user",
        content: [{ type: "file", mediaType: "image/png", data: image }],
      },
    ];
    const record = await createContextCompactionRecord(
      messages,
      "Image summary",
      1
    );
    const signed = await signContextCompactionRecord(
      record,
      signingKey,
      binding
    );
    const options = { ...binding, keys: [signingKey], requireSignature: true };
    const uiHistory = [
      {
        role: "user",
        parts: [{ type: "file", mediaType: "image/png", url: image }],
      },
      {
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "Done.",
            providerMetadata: { mcpjam: { compaction: signed } },
          },
        ],
      },
    ];

    expect(await findLatestRecord(uiHistory, options)).toEqual(signed);
    const edited = [
      {
        ...uiHistory[0],
        parts: [
          {
            type: "file",
            mediaType: "image/png",
            url: "data:image/png;base64,AQIE",
          },
        ],
      },
      uiHistory[1],
    ];
    expect(await findLatestRecord(edited, options)).toBeUndefined();
  });

  it("does not reuse records when covered user media cannot be fingerprinted", async () => {
    const messages = [
      {
        role: "user",
        parts: [
          {
            type: "file",
            mediaType: "image/png",
            url: "https://example.test/image.png",
          },
        ],
      },
    ];
    const record = await createContextCompactionRecord(
      messages,
      "Image summary",
      1
    );
    const signed = await signContextCompactionRecord(
      record,
      signingKey,
      binding
    );
    const history = [
      ...messages,
      {
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "Done.",
            providerMetadata: { mcpjam: { compaction: signed } },
          },
        ],
      },
    ];

    expect(
      await findLatestRecord(history, {
        ...binding,
        keys: [signingKey],
        requireSignature: true,
      })
    ).toBeUndefined();
  });

  it("requires and validates signatures before accepting browser records", async () => {
    const record = await createContextCompactionRecord(
      contextCompactionFixtureMessages,
      "The user asked to compare options.",
      4
    );
    const messages = [
      ...contextCompactionFixtureMessages.slice(0, 4),
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Done.",
            providerMetadata: { mcpjam: { compaction: record } },
          },
        ],
      },
    ];
    const options = {
      ...binding,
      keys: [signingKey],
      requireSignature: true,
    };
    expect(await findLatestRecord(messages, options)).toBeUndefined();

    const signed = await signContextCompactionRecord(
      record,
      signingKey,
      binding
    );
    const signedMessages = [
      ...messages.slice(0, 4),
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Done.",
            providerMetadata: { mcpjam: { compaction: signed } },
          },
        ],
      },
    ];
    expect(await findLatestRecord(signedMessages, options)).toEqual(signed);
  });

  it("reads the latest valid usage hint from model or UI metadata", () => {
    expect(
      findLatestUsage([
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Done.",
              providerOptions: {
                mcpjam: { usage: { inputTokens: 80, outputTokens: 5 } },
              },
            },
          ],
        },
      ])
    ).toEqual({ inputTokens: 80, outputTokens: 5 });
    expect(
      findLatestUsage([
        {
          role: "assistant",
          parts: [
            {
              type: "text",
              text: "Done.",
              providerMetadata: {
                mcpjam: { usage: { inputTokens: 90, outputTokens: 10 } },
              },
            },
          ],
        },
      ])
    ).toEqual({ inputTokens: 90, outputTokens: 10 });
  });

  it("strips only compaction and usage metadata from model requests", () => {
    const message = {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "Done.",
          providerOptions: {
            mcpjam: {
              compaction: { v: 1 },
              usage: { inputTokens: 1, outputTokens: 2 },
              ephemeralPluginContext: true,
            },
          },
        },
      ],
    };
    expect(stripContextCompactionMetadata(message)).toEqual({
      role: "assistant",
      content: [
        {
          type: "text",
          text: "Done.",
          providerOptions: {
            mcpjam: { ephemeralPluginContext: true },
          },
        },
      ],
    });
    expect(message.content[0].providerOptions.mcpjam.compaction).toEqual({
      v: 1,
    });
  });
});
