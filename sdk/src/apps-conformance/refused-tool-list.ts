/** Recover tool metadata for Apps discovery when the client rejects a malformed tool entry. */

import type { RpcLogEvent } from "../mcp-client-manager/index.js";
import type { MCPListedTool } from "./grading.js";
import { isPlainObject } from "./ui-resource-content.js";

/** `SdkErrorCode.InvalidResult`, matched by its string value. */
const INVALID_RESULT_CODE = "INVALID_RESULT";

/** Every JSON-RPC message the run sent and received, in order. */
export class RpcTranscript {
  readonly sent: unknown[] = [];
  readonly received: unknown[] = [];

  constructor(private readonly forward?: (event: RpcLogEvent) => void) {}

  readonly log = (event: RpcLogEvent): void => {
    if (event.direction === "send") this.sent.push(event.message);
    else this.received.push(event.message);
    this.forward?.(event);
  };
}

/**
 * The raw tools of the refused `tools/list`, or `undefined` when the refusal
 * is about anything but a tool entry (the list itself, a 2026-07-28 caching
 * field): then the list is not gradable, and stays a failed listing.
 */
export function toolsFromRefusedList(
  error: unknown,
  transcript: RpcTranscript
): MCPListedTool[] | undefined {
  if ((error as { code?: unknown } | null)?.code !== INVALID_RESULT_CODE) {
    return undefined;
  }
  const message = error instanceof Error ? error.message : String(error);
  const issues = parseIssues(message.slice(message.indexOf("[")));
  if (
    !issues?.length ||
    !issues.every(
      (issue) => issue.path?.[0] === "tools" && typeof issue.path[1] === "number"
    )
  ) {
    return undefined;
  }
  const requestIds = new Set(
    transcript.sent.flatMap((message) =>
      isPlainObject(message) && message.method === "tools/list"
        ? [String(message.id)]
        : []
    )
  );
  const answer = transcript.received
    .filter(
      (message): message is Record<string, unknown> =>
        isPlainObject(message) &&
        requestIds.has(String(message.id)) &&
        isPlainObject(message.result)
    )
    .pop();
  const tools = isPlainObject(answer?.result) ? answer.result.tools : undefined;
  return Array.isArray(tools)
    ? (tools.filter(
        (tool) => isPlainObject(tool) && typeof tool.name === "string"
      ) as MCPListedTool[])
    : undefined;
}

function parseIssues(
  json: string
): Array<{ path?: Array<string | number> }> | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
