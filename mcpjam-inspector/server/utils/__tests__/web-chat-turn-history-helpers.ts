import {
  readMcpOriginalResult,
} from "../../../shared/mcp-tool-origin-metadata.js";
import { transcriptToUIMessages } from "../../../client/src/lib/transcript-to-ui-messages.js";
import {
  historyProvenanceContextFor,
  verifyClientHistory,
} from "../history-provenance.js";
import { expect } from "vitest";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function findPersistedToolResult(
  messages: readonly unknown[] | undefined,
): Record<string, unknown> | undefined {
  for (const message of messages ?? []) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    const result = message.content.find(
      (part) => isRecord(part) && part.type === "tool-result",
    );
    if (isRecord(result)) return result;
  }
}

export function assistantFromPersistedOwnerSnapshot(
  messages: readonly unknown[] | undefined,
) {
  const assistant = transcriptToUIMessages(messages ?? []).find(
    (message) => message.role === "assistant",
  );
  if (!assistant) throw new Error("Owner transcript has no assistant message");
  return assistant;
}

export function readPersistedOriginalResult(part: unknown): unknown {
  return isRecord(part)
    ? readMcpOriginalResult(part.providerOptions)
    : undefined;
}

export function coldToolMetadataManager(tools: unknown) {
  const metadata = new Map<string, unknown>();
  return {
    disconnectAllServers: async () => {},
    hasServer: () => false,
    getAllToolsMetadata: () => ({}),
    getToolMetadata: (serverId: string, toolName: string) =>
      metadata.get(`${serverId}\0${toolName}`),
    listTools: async (serverId: string) => {
      const entries = isRecord(tools)
        ? Object.entries(tools).filter(
            ([, value]) => isRecord(value) && value._serverId === serverId,
          )
        : [];
      const listedTools = entries.map(([name, value]) => ({
        name,
        _meta: isRecord(value) ? value._meta : undefined,
      }));
      for (const listedTool of listedTools) {
        metadata.set(`${serverId}\0${listedTool.name}`, listedTool._meta);
      }
      return { tools: listedTools };
    },
  };
}

function isManagerWithListTools(
  value: unknown,
): value is { listTools: (serverId: string) => Promise<unknown> } {
  return isRecord(value) && typeof value.listTools === "function";
}

export async function populateColdToolMetadataCache(
  options: unknown,
): Promise<void> {
  if (
    !isRecord(options) ||
    !isManagerWithListTools(options.mcpClientManager) ||
    !Array.isArray(options.selectedServers)
  ) {
    return;
  }
  for (const serverId of options.selectedServers) {
    if (typeof serverId === "string") {
      await options.mcpClientManager.listTools(serverId);
    }
  }
}

export function localToolCallSteps(
  usage: unknown,
  reply: unknown[],
): unknown[][] {
  return [
    [
      { type: "stream-start", warnings: [] },
      {
        type: "tool-call",
        toolCallId: "call_local_1",
        toolName: "list_issues",
        input: JSON.stringify({ state: "open" }),
      },
      {
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage,
      },
    ],
    reply,
  ];
}

export function localModelOutput(structuredVisible: boolean, marker: string) {
  return structuredVisible
    ? {
        type: "json" as const,
        value: { marker, text: "GENUINE_LOCAL_OUTPUT" },
      }
    : { type: "text" as const, value: "GENUINE_LOCAL_OUTPUT" };
}

export function ownerResultExpectation(rawResult: unknown, output: unknown) {
  return {
    output,
    result: rawResult,
    providerOptions: { mcpjam: { originalResult: rawResult } },
  };
}

export function assertOwnerPersistedResult(
  messages: readonly unknown[] | undefined,
  rawResult: unknown,
  output: unknown,
): void {
  expect(findPersistedToolResult(messages)).toMatchObject(
    ownerResultExpectation(rawResult, output),
  );
}

export function assertRawOwnerResult(part: unknown, rawResult: unknown): void {
  expect(part).toMatchObject({ result: rawResult });
  expect(readPersistedOriginalResult(part)).toEqual(rawResult);
}

export function assertLastPersistedRawResult(
  snapshots: readonly (readonly unknown[])[] | undefined,
  rawResult: unknown,
): void {
  expect(snapshots).toHaveLength(2);
  assertRawOwnerResult(
    findPersistedToolResult(snapshots?.at(-1)),
    rawResult,
  );
}

export function assertProjectedPrompt(
  prompt: string,
  marker: string,
  structuredVisible: boolean,
  expectedReply = false,
): void {
  expect(prompt).toContain("call_local_1");
  expect(prompt).toContain("GENUINE_LOCAL_OUTPUT");
  if (expectedReply) expect(prompt).toContain("GENUINE_LOCAL_REPLY");
  expect(prompt).not.toContain("Result unavailable");
  if (structuredVisible) expect(prompt).toContain(marker);
  else expect(prompt).not.toContain(marker);
  expect(prompt).not.toContain("owner-only result");
}

export async function runProjectedFollowup<TOptions>(
  runTurn: (messages: unknown[], options: TOptions) => Promise<unknown[]>,
  messages: unknown[],
  options: TOptions,
  providerPrompts: unknown[],
  marker: string,
  structuredVisible: boolean,
  expectedReply = false,
): Promise<void> {
  providerPrompts.length = 0;
  await runTurn(messages, options);
  assertProjectedPrompt(
    JSON.stringify(providerPrompts[0]),
    marker,
    structuredVisible,
    expectedReply,
  );
}

export function assertRawLiveToolOutput(
  message: unknown,
  toolCallId: string,
  rawResult: unknown,
): void {
  const parts = isRecord(message) && Array.isArray(message.parts)
    ? message.parts
    : [];
  const toolPart = parts.find(
    (part) => isRecord(part) && part.toolCallId === toolCallId,
  );
  expect(isRecord(toolPart) ? toolPart.output : undefined).toEqual(rawResult);
  const callMetadata = isRecord(toolPart)
    ? toolPart.callProviderMetadata
    : undefined;
  const resultMetadata = isRecord(toolPart)
    ? toolPart.resultProviderMetadata
    : undefined;
  const callMcpjam = isRecord(callMetadata) ? callMetadata.mcpjam : undefined;
  const resultMcpjam = isRecord(resultMetadata)
    ? resultMetadata.mcpjam
    : undefined;
  expect(isRecord(callMcpjam) ? callMcpjam.serverId : undefined).toBe("srv-1");
  expect(isRecord(callMcpjam) ? callMcpjam.callSig : undefined).toEqual(
    expect.any(String),
  );
  expect(isRecord(resultMcpjam) ? resultMcpjam.resultSig : undefined).toEqual(
    expect.any(String),
  );
  const hasOriginalResult =
    isRecord(resultMcpjam) && resultMcpjam.originalResult !== undefined;
  expect(
    isRecord(resultMcpjam) && typeof resultMcpjam.presentationSig === "string",
  ).toBe(hasOriginalResult);
  const verification = verifyClientHistory(
    [message],
    historyProvenanceContextFor("project_1", "chat_1"),
  );
  expect(verification.unverifiedToolCalls).toBe(0);
  expect(verification.unverifiedToolResults).toBe(0);
  const serialized = JSON.stringify(message);
  expect(serialized).not.toContain("outputTemplate");
  expect(serialized).not.toContain("resourceUri");
}

const callbacks = [
  { callback: "organization", directProvider: false },
  { callback: "direct", directProvider: true },
] as const;

const visibilityModes = [
  {
    visibility: "legacy",
    toolMetadata: { "openai/outputTemplate": "ui://legacy" },
    structuredMarker: "PRIVATE_LOCAL_STRUCTURED",
    structuredVisible: false,
  },
  {
    visibility: "modern dual-metadata",
    toolMetadata: {
      ui: { resourceUri: "ui://modern" },
      "openai/outputTemplate": "ui://modern",
    },
    structuredMarker: "PUBLIC_LOCAL_STRUCTURED",
    structuredVisible: false,
  },
] as const;

export const webChatHistoryCallbackCases = callbacks.flatMap((callback) =>
  visibilityModes.map((visibility) => ({ ...callback, ...visibility })),
);
