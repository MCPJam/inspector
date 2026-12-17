import { PromptResult } from "../PromptResult.js";
import type { PromptResultData } from "../types.js";

/** The plain data behind a `PromptResult`, as `PromptResult.from` takes it. */
export function promptResultData(result: PromptResult): PromptResultData {
  return {
    ...(result.recordedContext
      ? { recordedContext: result.recordedContext }
      : {}),
    prompt: result.getPrompt(),
    messages: result.getMessages(),
    text: result.text,
    toolCalls: result.getToolCalls(),
    malformedToolCalls: result.getMalformedToolCalls(),
    usage: result.getUsage(),
    latency: result.getLatency(),
    ...(result.getError() !== undefined ? { error: result.getError() } : {}),
    ...(result.getProvider() !== undefined
      ? { provider: result.getProvider() }
      : {}),
    ...(result.getModel() !== undefined ? { model: result.getModel() } : {}),
    widgetSnapshots: result.getWidgetSnapshots(),
    spans: result.getSpans(),
  };
}

/**
 * Converts an engine value into JSON the client can read: prompt results
 * become their data, errors become `{ name, message }`, maps become objects,
 * and functions, symbols and cycles are dropped.
 */
export function toWire(value: unknown): unknown {
  return convert(value, new WeakSet());
}

function convert(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") {
    return typeof value === "function" || typeof value === "symbol"
      ? undefined
      : value;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (value instanceof PromptResult) {
      return convert(promptResultData(value), seen);
    }
    if (value instanceof Error) {
      return { name: value.name, message: value.message };
    }
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Map) {
      return convert(Object.fromEntries(value), seen);
    }
    if (value instanceof Set) return convert([...value], seen);
    if (ArrayBuffer.isView(value)) return undefined;
    if (Array.isArray(value)) {
      return value.map((item) => {
        const converted = convert(item, seen);
        return converted === undefined ? null : converted;
      });
    }
    // Null-prototype, so a `__proto__` key in tool output stays an own key.
    const out = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of Object.entries(value)) {
      const converted = convert(item, seen);
      if (converted !== undefined) out[key] = converted;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}
