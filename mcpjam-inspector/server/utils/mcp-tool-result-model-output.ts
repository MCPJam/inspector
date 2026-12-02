import {
  PLUGIN_MESSAGE_TEXT_PART,
  pluginMessageTextSchema,
} from "@/shared/plugin-message";
import {
  PLUGIN_MENTION_PART,
  pluginMentionModelText,
} from "@/shared/plugin-mentions";
import { convertToModelMessages } from "ai";
import { isCallToolResult } from "@modelcontextprotocol/client";
import type { ModelMessage, ToolResultOutput } from "@ai-sdk/provider-utils";
import {
  type McpLinkedResourceReader,
  type McpModelVisibleToolResultPolicy,
  mcpCallToolResultToModelOutput,
  mcpCallToolResultToModelOutputWithLinkedResources,
  projectMcpToolResultForModel,
  projectToolResultByRule,
  readModelOutputImage,
  scrubMetaFromToolResult,
  structuredContentRuleOf,
} from "@mcpjam/sdk";
import {
  hasMcpToolResultSignature,
  readMcpToolOriginServerId,
  stripMcpToolOriginMetadata,
} from "@/shared/mcp-tool-origin-metadata";
import { UI_CONTEXT_PART_TYPE, renderUiContextText } from "@/shared/ui-context";
import { unwrapToolOutputEnvelope } from "@/shared/tool-output-envelope";
import { provenanceMarksOf } from "./history-provenance.js";

export type McpToolResultModelOutputOptions =
  McpModelVisibleToolResultPolicy & {
    readLinkedResource?: (params: {
      serverId: string;
      uri: string;
      options?: { abortSignal?: AbortSignal };
    }) => Promise<unknown>;
    resolveLinkedResourceServerId?: (params: {
      toolCallId?: string;
      toolName?: string;
    }) => string | undefined | Promise<string | undefined>;
    resolveToolMetadata?: (params: {
      serverId: string;
      toolCallId?: string;
      toolName: string;
    }) => unknown | undefined | Promise<unknown | undefined>;
    abortSignal?: AbortSignal;
  };

function canReplaySourcelessImageMedia(
  options: McpModelVisibleToolResultPolicy,
): boolean {
  const policy = options.modelVisibleMcpToolResults;
  const directImages = policy?.directContent?.image ?? true;
  const embeddedImages =
    (policy?.embeddedResources?.blob?.enabled ?? true) &&
    (policy?.embeddedResources?.blob?.image ?? true);
  const linkedImages =
    (policy?.linkedResources?.blob?.enabled ?? true) &&
    (policy?.linkedResources?.blob?.image ?? true);

  return directImages && embeddedImages && linkedImages;
}

function linkedResourceReaderForPart(
  part: unknown,
  fallbackServerId: string | undefined,
  options: McpToolResultModelOutputOptions,
): McpLinkedResourceReader | undefined {
  const serverId = readServerIdFromToolResultPart(part) ?? fallbackServerId;
  if (typeof serverId !== "string" || !options.readLinkedResource) {
    return undefined;
  }

  return ({ uri, options: readOptions }) =>
    options.readLinkedResource!({
      serverId,
      uri,
      options: readOptions,
    });
}

function readServerIdFromToolResultPart(part: unknown): string | undefined {
  if (!part || typeof part !== "object") return undefined;
  const record = part as Record<string, unknown>;
  const legacy = record.serverId;
  if (typeof legacy === "string" && legacy.length > 0) {
    return legacy;
  }
  return readMcpToolOriginServerId(record.providerOptions);
}

function readToolCallId(part: unknown): string | undefined {
  if (!part || typeof part !== "object") return undefined;
  const toolCallId = (part as { toolCallId?: unknown }).toolCallId;
  return typeof toolCallId === "string" && toolCallId.length > 0
    ? toolCallId
    : undefined;
}

function readToolName(part: unknown): string | undefined {
  if (!part || typeof part !== "object") return undefined;
  const toolName = (part as { toolName?: unknown }).toolName;
  return typeof toolName === "string" && toolName.length > 0
    ? toolName
    : undefined;
}

function readPartType(part: unknown): string | undefined {
  if (!part || typeof part !== "object") return undefined;
  const type = (part as { type?: unknown }).type;
  return typeof type === "string" ? type : undefined;
}

function readRawMcpResultFromPart(part: unknown): unknown | undefined {
  if (!part || typeof part !== "object" || Array.isArray(part)) {
    return undefined;
  }
  const result = (part as { result?: unknown }).result;
  return result && typeof result === "object" && !Array.isArray(result)
    ? result
    : undefined;
}

function readRawResultSiblingFromPart(part: unknown): unknown {
  return isObjectRecord(part) ? part.result : undefined;
}

function hasImageResourceLinkCandidate(result: unknown): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return false;
  }
  const content = (result as { content?: unknown }).content;
  return (
    Array.isArray(content) &&
    content.some(
      (block) =>
        !!block &&
        typeof block === "object" &&
        !Array.isArray(block) &&
        (block as { type?: unknown }).type === "resource_link" &&
        typeof (block as { mimeType?: unknown }).mimeType === "string" &&
        (block as { mimeType: string }).mimeType.startsWith("image/"),
    )
  );
}

function isImageOmissionMarkerText(text: string): boolean {
  return (
    text.startsWith("[image omitted:") ||
    text.startsWith("[resource link omitted:") ||
    text.startsWith("[audio omitted:") ||
    text.startsWith("[embedded resource omitted") ||
    text.startsWith("[unsupported MCP content omitted:")
  );
}

function readReplayableImageModelOutput(
  output: unknown,
  options: { allowMedia: boolean },
): unknown | undefined {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return undefined;
  }

  const record = output as Record<string, unknown>;
  if (record.type !== "content" || !Array.isArray(record.value)) {
    return undefined;
  }

  let sawImageCandidate = false;
  let sawOmissionMarker = false;
  const value: unknown[] = [];

  for (const part of record.value) {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      return undefined;
    }
    const partRecord = part as Record<string, unknown>;
    if (partRecord.type === "text") {
      if (typeof partRecord.text !== "string") return undefined;
      if (isImageOmissionMarkerText(partRecord.text)) {
        sawOmissionMarker = true;
      }
      value.push({ type: "text", text: partRecord.text });
      continue;
    }

    // Any stored image shape (`file`, `image-data`, legacy `media`); the
    // re-validation below re-emits it as AI SDK 7's `file` part.
    const image = readModelOutputImage(partRecord);
    if (image) {
      sawImageCandidate = true;
      if (!options.allowMedia) {
        value.push({
          type: "text",
          text: "[image omitted: replayed image policy disabled]",
        });
        continue;
      }
      const validated = mcpCallToolResultToModelOutput({
        content: [
          {
            type: "image",
            data: image.data,
            mimeType: image.mediaType,
          },
        ],
      } as never);
      const validatedPart = validated?.value[0];
      if (!validatedPart) return undefined;
      value.push(validatedPart);
      continue;
    }

    return undefined;
  }

  if (!sawImageCandidate && !sawOmissionMarker) {
    return undefined;
  }

  return { type: "content", value };
}

export function createLinkedResourceServerIdResolver(args: {
  serverIds: readonly string[];
  listTools: (serverId: string) => Promise<{
    tools?: Array<{ name?: unknown }>;
  }>;
}): NonNullable<
  McpToolResultModelOutputOptions["resolveLinkedResourceServerId"]
> {
  const cache = new Map<string, Promise<string | undefined>>();
  return ({ toolName }) => {
    if (!toolName) return undefined;
    let cached = cache.get(toolName);
    if (!cached) {
      cached = (async () => {
        const matches: string[] = [];
        for (const serverId of args.serverIds) {
          try {
            const result = await args.listTools(serverId);
            if (
              Array.isArray(result.tools) &&
              result.tools.some((tool) => tool.name === toolName)
            ) {
              matches.push(serverId);
            }
          } catch {
            // Best-effort fallback only. Metadata-bearing results never use this.
          }
        }
        return matches.length === 1 ? matches[0] : undefined;
      })();
      cache.set(toolName, cached);
    }
    return cached;
  };
}

function stripInternalProviderOptions(part: unknown): unknown {
  if (!part || typeof part !== "object" || Array.isArray(part)) return part;
  const record = part as Record<string, unknown>;
  if (!record.providerOptions) return part;
  const stripped = stripMcpToolOriginMetadata(record.providerOptions);
  // Except the history provenance marks (MJ-009): the engine reads them to
  // leave out what the server could not verify, and persistence to leave it
  // unsigned.
  const marks = provenanceMarksOf(record.providerOptions);
  const providerOptions = marks ? { ...stripped, ...marks } : stripped;
  const { providerOptions: _providerOptions, ...rest } = record;
  return providerOptions ? { ...rest, providerOptions } : rest;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isJsonValue(value: unknown): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isObjectRecord(value) && Object.values(value).every(isJsonValue);
}

function isModelOutputFileData(value: unknown): boolean {
  if (!isObjectRecord(value)) return false;
  switch (value.type) {
    case "data":
      return (
        typeof value.data === "string" ||
        value.data instanceof Uint8Array ||
        value.data instanceof ArrayBuffer
      );
    case "url":
      return typeof value.url === "string" || value.url instanceof URL;
    case "reference":
      return typeof value.reference === "string";
    case "text":
      return typeof value.text === "string";
    default:
      return false;
  }
}

function isModelOutputContentPart(value: unknown): boolean {
  if (!isObjectRecord(value)) return false;
  if (value.type === "text") return typeof value.text === "string";
  if (value.type === "file") {
    return (
      typeof value.mediaType === "string" &&
      isModelOutputFileData(value.data)
    );
  }
  return (
    value.type === "file-data" &&
    typeof value.data === "string" &&
    typeof value.mediaType === "string"
  );
}

function isToolResultOutput(value: unknown): value is ToolResultOutput {
  if (!isObjectRecord(value)) return false;
  switch (value.type) {
    case "text":
    case "error-text":
      return typeof value.value === "string";
    case "json":
    case "error-json":
      return Object.prototype.hasOwnProperty.call(value, "value") &&
        isJsonValue(value.value);
    case "execution-denied":
      return value.reason === undefined || typeof value.reason === "string";
    case "content":
      return (
        Array.isArray(value.value) &&
        value.value.every(isModelOutputContentPart)
      );
    default:
      return false;
  }
}

function stripPrivateMcpToolResultPart(part: unknown): unknown {
  if (!isObjectRecord(part) || part.type !== "tool-result") return part;
  const rawOutput = unwrapToolOutputEnvelope(part.output, 5).value;
  const rawResult = unwrapToolOutputEnvelope(part.result, 5).value;
  const hasRawMcpResult = isCallToolResult(rawResult);
  const output = isCallToolResult(rawOutput)
    ? { type: "json", value: scrubMetaFromToolResult(rawOutput) }
    : part.output;
  if (!hasRawMcpResult && output === part.output) return part;
  const safePart = { ...part };
  if (hasRawMcpResult) delete safePart.result;
  return {
    ...safePart,
    ...(output === part.output ? {} : { output }),
  };
}

export async function mapMcpImageToolOutputs(
  messages: ModelMessage[],
  options: McpToolResultModelOutputOptions = {},
): Promise<ModelMessage[]> {
  const mappedMessages: ModelMessage[] = [];
  const serverIdByToolCallId = new Map<string, string>();

  for (const message of messages) {
    if (!Array.isArray(message.content)) {
      mappedMessages.push(message);
      continue;
    }

    let didChange = false;
    const content: unknown[] = [];

    for (const part of message.content) {
      const toolCallId = readToolCallId(part);
      if (toolCallId && readPartType(part) === "tool-call") {
        const serverId = readServerIdFromToolResultPart(part);
        if (serverId) {
          serverIdByToolCallId.set(toolCallId, serverId);
        }
      }

      if (message.role !== "tool") {
        const stripped = stripInternalProviderOptions(part);
        if (stripped !== part) didChange = true;
        content.push(stripped);
        continue;
      }

      if (part.type !== "tool-result") {
        const stripped = stripInternalProviderOptions(part);
        if (stripped !== part) didChange = true;
        content.push(stripped);
        continue;
      }

      let serverId =
        readServerIdFromToolResultPart(part) ??
        (toolCallId ? serverIdByToolCallId.get(toolCallId) : undefined);
      const rawResultValue = readRawMcpResultFromPart(part);
      const outputEnvelope = unwrapToolOutputEnvelope(part.output, 5);
      const resultEnvelope = unwrapToolOutputEnvelope(
        readRawResultSiblingFromPart(part),
        5,
      );
      const outputValue = outputEnvelope.value;
      if (
        serverId &&
        (outputEnvelope.status === "limit_exceeded" ||
          resultEnvelope.status === "limit_exceeded")
      ) {
        const safeOutput = {
          type: "text",
          value: "[tool result omitted: nesting limit exceeded]",
        };
        const strippedPart = stripInternalProviderOptions(part);
        if (!isObjectRecord(strippedPart)) {
          didChange = true;
          content.push(strippedPart);
          continue;
        }
        didChange = true;
        const safePart: Record<string, unknown> = {
          ...strippedPart,
          output: safeOutput,
        };
        delete safePart.result;
        content.push(safePart);
        continue;
      }
      const rawMcpResult = isCallToolResult(rawResultValue)
        ? rawResultValue
        : isCallToolResult(resultEnvelope.value)
          ? resultEnvelope.value
          : isCallToolResult(outputValue)
            ? outputValue
            : undefined;
      if (!rawMcpResult) {
        const replayedModelOutput = readReplayableImageModelOutput(
          outputValue,
          { allowMedia: canReplaySourcelessImageMedia(options) },
        );
        if (replayedModelOutput) {
          didChange = true;
          content.push({
            ...(stripInternalProviderOptions(part) as Record<string, unknown>),
            output: replayedModelOutput,
          });
          continue;
        }
        const stripped = stripInternalProviderOptions(part);
        if (
          serverId &&
          outputEnvelope.status === "ok" &&
          outputValue !== part.output &&
          hasMcpToolResultSignature(
            isObjectRecord(part) ? part.providerOptions : undefined,
          ) &&
          isToolResultOutput(outputValue) &&
          isObjectRecord(stripped)
        ) {
          didChange = true;
          content.push({ ...stripped, output: outputValue });
          continue;
        }
        if (stripped !== part) didChange = true;
        content.push(stripped);
        continue;
      }

      if (
        !serverId &&
        hasImageResourceLinkCandidate(rawMcpResult)
      ) {
        serverId = await options.resolveLinkedResourceServerId?.({
          toolCallId,
          toolName: readToolName(part),
        });
      }

      const toolName = readToolName(part);
      const toolMetadata =
        serverId && toolName
          ? await options.resolveToolMetadata?.({
              serverId,
              toolCallId,
              toolName,
            })
          : undefined;
      if (isObjectRecord(toolMetadata)) {
        const modelOutput = await projectMcpToolResultForModel(
          rawMcpResult,
          toolMetadata,
          {
            modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
            readResource: linkedResourceReaderForPart(part, serverId, options),
            abortSignal: options.abortSignal,
          },
        );
        const strippedPart = stripPrivateMcpToolResultPart(
          stripInternalProviderOptions(part),
        );
        if (!isObjectRecord(strippedPart)) {
          didChange = true;
          content.push(strippedPart);
          continue;
        }
        didChange = true;
        content.push({
          ...strippedPart,
          output: modelOutput,
        });
        continue;
      }

      if (!serverId) {
        const stripped = stripInternalProviderOptions(part);
        if (stripped !== part) didChange = true;
        content.push(stripped);
        continue;
      }

      const rawOutputValue = scrubMetaFromToolResult(rawMcpResult);
      const strippedPart = stripPrivateMcpToolResultPart(
        stripInternalProviderOptions(part),
      );
      if (rawOutputValue == null || typeof rawOutputValue !== "object") {
        if (strippedPart !== part) didChange = true;
        content.push(strippedPart);
        continue;
      }

      // Earlier turns replay under the host's client rule, so a second turn
      // sees no more of a result than the first one did.
      const rule = structuredContentRuleOf(options.modelVisibleMcpToolResults);
      if (
        rule &&
        Array.isArray((rawOutputValue as { content?: unknown }).content)
      ) {
        didChange = true;
        content.push({
          ...(strippedPart as Record<string, unknown>),
          output: await projectToolResultByRule(
            rawOutputValue as Parameters<typeof projectToolResultByRule>[0],
            rule,
            {
              modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
              readResource: linkedResourceReaderForPart(part, serverId, options),
              abortSignal: options.abortSignal,
            },
          ),
        });
        continue;
      }

      const replayedModelOutput = readReplayableImageModelOutput(
        rawOutputValue,
        { allowMedia: canReplaySourcelessImageMedia(options) },
      );
      if (replayedModelOutput) {
        didChange = true;
        content.push({
          ...(strippedPart as Record<string, unknown>),
          output: replayedModelOutput,
        });
        continue;
      }

      const readResource = linkedResourceReaderForPart(
        part,
        serverId,
        options,
      );
      const modelOutput = readResource
        ? await mcpCallToolResultToModelOutputWithLinkedResources(
            rawOutputValue as any,
            {
              modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
              readResource,
              abortSignal: options.abortSignal,
            },
          )
        : mcpCallToolResultToModelOutput(rawOutputValue as any, {
            modelVisibleMcpToolResults: options.modelVisibleMcpToolResults,
          });
      if (!modelOutput) {
        if (strippedPart !== part) didChange = true;
        content.push(strippedPart);
        continue;
      }

      didChange = true;
      content.push({
        ...(strippedPart as Record<string, unknown>),
        output: modelOutput,
      });
    }

    mappedMessages.push(
      didChange ? ({ ...message, content } as ModelMessage) : message,
    );
  }

  return mappedMessages;
}

/**
 * Turn MCPJam's own data parts into model-visible content.
 *
 * `convertToModelMessages` SILENTLY DROPS every data part unless this is
 * supplied — the part reaches the server, validates, and then vanishes on
 * the way to the model with no error anywhere. Any new `data-*` part MCPJam
 * ships has to be handled here or it does nothing at all.
 *
 * Returning `undefined` ignores the part, which is the right outcome for an
 * unknown or malformed one: orientation is a nice-to-have, and a bad block
 * must not fail a turn the user is waiting on.
 */
function convertMcpjamDataPart(part: {
  type: string;
  data?: unknown;
}): { type: "text"; text: string } | undefined {
  if (part.type === PLUGIN_MESSAGE_TEXT_PART)
    return {
      type: "text",
      text: pluginMessageTextSchema.parse(part.data).text,
    };
  if (part.type === PLUGIN_MENTION_PART)
    return { type: "text", text: pluginMentionModelText(part.data) };
  if (part.type !== UI_CONTEXT_PART_TYPE) return undefined;
  const text = renderUiContextText(part.data);
  return text ? { type: "text", text } : undefined;
}

/**
 * AI SDK 7 turns every UI file part (an attached image, an App message's
 * screenshot) into `data: { type: "url", url: new URL(...) }`. A `URL` object
 * survives neither `structuredClone` (the live trace copies each request,
 * which failed the whole turn) nor JSON (it reaches the backend as a string
 * inside a shape its schema doesn't accept as a URL). The bare URL string is
 * the AI SDK 6 shape both sides read: AI SDK 7 parses a string `data` as a URL
 * first, so a `data:` URL still becomes inline bytes with its media type.
 */
function wireSafeFileData(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = (message.content as unknown[]).map((part) => {
      if (!part || typeof part !== "object") return part;
      const record = part as Record<string, unknown>;
      const data = record.data as { type?: unknown; url?: unknown } | undefined;
      if (
        (record.type !== "file" && record.type !== "reasoning-file") ||
        !data ||
        data.type !== "url" ||
        !(data.url instanceof URL)
      )
        return part;
      changed = true;
      return { ...record, data: data.url.href };
    });
    return changed ? ({ ...message, content } as ModelMessage) : message;
  });
}

export async function convertToMcpjamModelMessages(
  messages: Parameters<typeof convertToModelMessages>[0],
  options: McpToolResultModelOutputOptions = {},
): Promise<ModelMessage[]> {
  const replayOptions = {
    ...options,
    readLinkedResource: undefined,
    resolveLinkedResourceServerId: undefined,
  };
  return mapMcpImageToolOutputs(
    wireSafeFileData(
      (await convertToModelMessages(messages, {
        convertDataPart: convertMcpjamDataPart as never,
      })) as ModelMessage[],
    ),
    replayOptions,
  );
}
