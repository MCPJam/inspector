// "If specified, MUST be a series of labels separated by dots (`.`), followed by a slash (`/`)."
// https://modelcontextprotocol.io/specification/2025-11-25/basic#_meta
// Audit-4 covers separators only. Audits 5–7 cover label edges, label characters, and name edges.

import { getNumericStatus } from "../../mcp-client-manager/errors.js";
import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type {
  MCPCheckResult,
  MCPClientCheckContext,
  MCPClientCheckDefinition,
} from "../types.js";
import type {
  ObservedWireMessage,
  WireObservationRecorder,
} from "../wire-observations.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-format";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

// Only follow MCP containers. Schemas, structuredContent, arguments, and
// metadata values may themselves contain arbitrary objects named _meta.
const containers = [
  "tools",
  "prompts",
  "resources",
  "resourceTemplates",
  "contents",
  "messages",
  "content",
  "resource",
  "roots",
  "tasks",
  "task",
] as const;

export function* metadataKeys(value: unknown): Generator<string> {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    if (!isObject(current)) continue;
    if (isObject(current._meta)) yield* Object.keys(current._meta);
    for (const field of containers) {
      if (field in current) pending.push(current[field]);
    }
    if (isObject(current.inputRequests)) {
      for (const request of Object.values(current.inputRequests)) {
        if (isObject(request)) pending.push(request.params);
      }
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordedResult({ message, requestMethod }: ObservedWireMessage) {
  if (
    requestMethod !== undefined &&
    isObject(message) &&
    message.jsonrpc === "2.0" &&
    (typeof message.id === "number" || typeof message.id === "string") &&
    !("method" in message) &&
    !("error" in message) &&
    isObject(message.result)
  ) {
    return message.result;
  }
  return undefined;
}

export function recordedMetadataPayload(
  observation: ObservedWireMessage
): unknown {
  const { message } = observation;
  if (!isObject(message) || message.jsonrpc !== "2.0") return undefined;
  const method = message.method;
  if (typeof method !== "string") return recordedResult(observation);
  if (
    "result" in message ||
    "error" in message ||
    (method.startsWith("notifications/") && "id" in message)
  ) {
    return undefined;
  }
  return message.params;
}

export function hasRecordedPingResult(
  observations: readonly ObservedWireMessage[]
): boolean {
  return observations.some(
    (observation) =>
      observation.requestMethod === "ping" &&
      recordedResult(observation) !== undefined
  );
}

function grade(
  observations: readonly ObservedWireMessage[],
  durationMs: number
): MCPCheckResult {
  let prefixCount = 0;
  for (const observation of observations) {
    const { origin } = observation;
    for (const key of metadataKeys(recordedMetadataPayload(observation))) {
      const slash = key.indexOf("/");
      if (slash < 0) continue;
      const prefix = key.slice(0, slash);
      if (prefix.split(".").includes("")) {
        return failedResult(
          metadata,
          durationMs,
          "The server sent a metadata key with an empty prefix label.",
          { key, origin }
        );
      }
      prefixCount++;
    }
  }
  if (prefixCount === 0) {
    return notApplicableResult(
      metadata,
      "The server sent no prefixed _meta keys.",
      { prefixCount }
    );
  }
  return passedResult(metadata, durationMs, { prefixCount });
}

// Both prefix checks share the normal ping. A failed request can leave no
// recorded reply, so remember the attempt for the lifetime of this run.
const metadataPings = new WeakMap<WireObservationRecorder, Promise<unknown>>();

export function needsMetadataPing(ctx: MCPClientCheckContext): boolean {
  return (
    ctx.config.era === "legacy" &&
    !hasRecordedPingResult(ctx.recorder?.observations ?? [])
  );
}

export function pingForMetadata(ctx: MCPClientCheckContext): Promise<unknown> {
  const { recorder, config } = ctx;
  const previous = recorder && metadataPings.get(recorder);
  if (previous) return previous;
  const ping = ctx.manager.pingServer(ctx.serverId, { signal: config.signal });
  if (recorder) metadataPings.set(recorder, ping);
  return ping;
}

function gradeAfterPingFailure(
  observations: readonly ObservedWireMessage[],
  durationMs: number
): MCPCheckResult | undefined {
  const observed = grade(observations, durationMs);
  if (observed.status !== "skipped" || hasRecordedPingResult(observations)) {
    return observed;
  }
  return undefined;
}

export const META_KEY_PREFIX_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run(ctx) {
    const startedAt = Date.now();
    const observations = ctx.recorder?.observations ?? [];
    if (needsMetadataPing(ctx)) {
      const existing = grade(observations, Date.now() - startedAt);
      // Ping is a fallback for missing evidence. Later checks can still reveal a bad key.
      if (existing.status !== "skipped") return existing;
      try {
        await pingForMetadata(ctx);
      } catch (error) {
        ctx.config.signal?.throwIfAborted();
        const observed = gradeAfterPingFailure(
          observations,
          Date.now() - startedAt
        );
        if (observed) return observed;
        return couldNotRunResult(
          metadata,
          "The server did not return a usable ping reply to check for metadata.",
          {
            pingFailed: true,
            reason: errorMessage(error),
            status: getNumericStatus(error),
          }
        );
      }
    }
    return grade(observations, Date.now() - startedAt);
  },
};

// Later checks can discover the first prefixed key or an invalid one.
// Only revisit results that actually inspected metadata, preserving version
// skips, connection failures, and login requirements.
export function withRecordedMetaPrefixes(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[]
): MCPCheckResult[] {
  return checks.map((check) => {
    if (check.id !== ID) return check;
    if (check.details?.pingFailed && check.details.status !== 401) {
      return gradeAfterPingFailure(observations, check.durationMs) ?? check;
    }
    return check.details?.prefixCount !== undefined
      ? grade(observations, check.durationMs)
      : check;
  });
}
