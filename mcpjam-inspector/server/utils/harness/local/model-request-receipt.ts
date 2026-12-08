import type { HarnessModelRequestReceipt } from "@/shared/harness-model-request";

const MAX_RESPONSE_FRAME = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function entries(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function countRequestTools(body: Buffer): HarnessModelRequestReceipt {
  const request = parse(body.toString("utf8"));
  if (!request) return {};
  let inlineSchemas = 0;
  let deferredDefinitions = 0;
  let references = 0;
  for (const value of entries(request.tools)) {
    const tool = record(value);
    if (tool?.type === "tool_reference") references++;
    else if (tool?.defer_loading === true) deferredDefinitions++;
    else if (tool?.input_schema || tool?.parameters || record(tool?.function)?.parameters) inlineSchemas++;
  }
  const blocks = [...entries(request.messages), ...entries(request.input), ...entries(request.system)];
  // Walk only protocol content containers, never tool arguments or schemas.
  for (let i = 0; i < blocks.length; i++) {
    const block = record(blocks[i]);
    if (block?.type === "tool_reference") references++;
    for (const content of entries(block?.content)) blocks.push(content);
  }
  return { inlineSchemas, deferredDefinitions, references };
}

function tokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function observeResponseUsage(
  receipt: HarnessModelRequestReceipt,
  anthropic: boolean,
  streamed: boolean,
) {
  const decoder = new TextDecoder();
  let pending = "";
  let discarded = false;
  let uncachedInput: number | undefined;

  const inspect = (text: string) => {
    const event = parse(text);
    const usage = record(record(event?.message)?.usage ?? record(event?.response)?.usage ?? event?.usage);
    if (!usage) return;
    const input = tokens(usage.input_tokens ?? usage.prompt_tokens);
    const output = tokens(usage.output_tokens ?? usage.completion_tokens);
    const details = record(usage.input_tokens_details ?? usage.prompt_tokens_details);
    const read = tokens(usage.cache_read_input_tokens ?? details?.cached_tokens);
    const write = tokens(usage.cache_creation_input_tokens ?? details?.cache_write_tokens);
    if (output !== undefined) receipt.outputTokens = output;
    if (read !== undefined) receipt.cacheReadTokens = read;
    if (write !== undefined) receipt.cacheWriteTokens = write;
    uncachedInput = input ?? uncachedInput;
    if (uncachedInput !== undefined) {
      receipt.inputTokens = uncachedInput + (anthropic
        ? (receipt.cacheReadTokens ?? 0) + (receipt.cacheWriteTokens ?? 0)
        : 0);
    }
  };

  return {
    chunk(bytes: Uint8Array) {
      const lines = streamed ? decoder.decode(bytes, { stream: true }).split("\n") : [decoder.decode(bytes, { stream: true })];
      for (let i = 0; i < lines.length; i++) {
        if (!discarded && pending.length + lines[i].length <= MAX_RESPONSE_FRAME) pending += lines[i];
        else discarded = true;
        if (i === lines.length - 1) break;
        if (!discarded && pending.startsWith("data:")) inspect(pending.slice(5));
        pending = "";
        discarded = false;
      }
    },
    finish() {
      if (!discarded) {
        if (!streamed) inspect(pending + decoder.decode());
        else if (pending.startsWith("data:")) inspect(pending.slice(5));
      }
    },
  };
}
