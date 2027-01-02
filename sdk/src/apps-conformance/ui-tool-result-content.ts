/**
 * `ui-tool-result-content-present`: a tool that links a UI still returns a
 * `content` array with at least one item. MCP Apps 2026-01-26, Server
 * Behavior: "Tools MUST return meaningful content array even when UI is
 * available".
 *
 * The first Apps check that calls a tool. Nothing a server lists says a tool
 * is safe to call, so it calls only the tools the operator named in
 * `fixtures.toolCalls`, and of those only the ones that link a UI: the
 * `content` of any other tool says nothing about a UI tool's result.
 */

import { isAuthorizationRefusal } from "../conformance-authorization.js";
import type { ConformanceCredentialSource } from "../conformance-login.js";
import { isUnauthorized401 } from "../mcp-client-manager/errors.js";
import type { MCPClientManager } from "../mcp-client-manager/index.js";
import {
  errorMessage,
  failedResult,
  loginSkip,
  passedResult,
  skippedResult,
} from "./check-results.js";
import type { RpcTranscript } from "./refused-tool-list.js";
import type {
  MCPAppsCheckId,
  MCPAppsCheckResult,
  MCPAppsToolCallFixture,
} from "./types.js";
import { isPlainObject } from "./ui-resource-content.js";

export const UI_TOOL_RESULT_CONTENT_CHECK =
  "ui-tool-result-content-present" satisfies MCPAppsCheckId;

/** One `tools/call` the check made, with what came back. */
export interface UiToolCallOutcome {
  toolName: string;
  /**
   * The `result` as the server sent it when the wire record has it, else the
   * client's parsed result. The client fills a missing `content` with `[]`,
   * so only the wire record can tell "no content" from "empty content".
   */
  result?: unknown;
  error?: unknown;
}

/** The last raw `result` a `tools/call` for `toolName` got since `sentFrom`. */
function rawToolResult(
  transcript: RpcTranscript,
  toolName: string,
  sentFrom: number,
  receivedFrom: number,
): unknown {
  const requestIds = new Set(
    transcript.sent.slice(sentFrom).flatMap((message) =>
      isPlainObject(message) &&
      message.method === "tools/call" &&
      isPlainObject(message.params) &&
      message.params.name === toolName
        ? [String(message.id)]
        : [],
    ),
  );
  const results = transcript.received
    .slice(receivedFrom)
    .flatMap((message) =>
      isPlainObject(message) &&
      requestIds.has(String(message.id)) &&
      "result" in message
        ? [message.result]
        : [],
    );
  return results.at(-1);
}

/**
 * Call each named tool that links a UI, one after the other, in the order
 * given. A named tool with no UI link is not called.
 */
export async function callUiToolFixtures(
  manager: Pick<MCPClientManager, "executeTool">,
  serverId: string,
  fixtures: readonly MCPAppsToolCallFixture[],
  uiToolNames: ReadonlySet<string>,
  transcript: RpcTranscript,
  signal?: AbortSignal,
): Promise<UiToolCallOutcome[]> {
  const outcomes: UiToolCallOutcome[] = [];
  for (const fixture of fixtures) {
    if (!uiToolNames.has(fixture.toolName)) continue;
    signal?.throwIfAborted();
    const sentFrom = transcript.sent.length;
    const receivedFrom = transcript.received.length;
    const raw = () =>
      rawToolResult(transcript, fixture.toolName, sentFrom, receivedFrom);
    try {
      const parsed = await manager.executeTool(
        serverId,
        fixture.toolName,
        fixture.arguments ?? {},
        { signal },
      );
      outcomes.push({ toolName: fixture.toolName, result: raw() ?? parsed });
    } catch (error) {
      signal?.throwIfAborted();
      // A result the client refused is still the server's answer.
      const result = raw();
      outcomes.push(
        result === undefined
          ? { toolName: fixture.toolName, error }
          : { toolName: fixture.toolName, result },
      );
    }
  }
  return outcomes;
}

export interface UiToolResultContentInput {
  /** Names of the listed tools that link a UI resource. */
  uiToolNames: readonly string[];
  /** Why `tools/list` failed, when it did. */
  toolsError?: unknown;
  credentials?: ConformanceCredentialSource;
  fixtures: readonly MCPAppsToolCallFixture[];
  /** One outcome per fixture that names a UI tool. */
  outcomes: readonly UiToolCallOutcome[];
}

const quoted = (names: readonly string[]) =>
  names.map((name) => `"${name}"`).join(", ");

/** Grade the calls already made. No I/O. */
export function gradeUiToolResultContent(
  input: UiToolResultContentInput,
): MCPAppsCheckResult {
  const id = UI_TOOL_RESULT_CONTENT_CHECK;
  const startedAt = Date.now();
  const { uiToolNames, toolsError, credentials, fixtures, outcomes } = input;

  if (toolsError) {
    return isAuthorizationRefusal(toolsError)
      ? loginSkip(id, credentials, toolsError)
      : skippedResult(
          id,
          "could-not-run",
          `tools/list failed: ${errorMessage(toolsError)}`,
        );
  }
  if (uiToolNames.length === 0) {
    return skippedResult(
      id,
      "not-applicable",
      "Skipping check because no tool links a UI resource",
    );
  }
  if (fixtures.length === 0) {
    return skippedResult(
      id,
      "not-applicable",
      "No tool call was given, so no UI tool was called. To run this check, pick a UI tool that is safe to call.",
      { uiTools: uiToolNames },
    );
  }

  const named = [...new Set(fixtures.map((fixture) => fixture.toolName))];
  const notUiTools = named.filter((name) => !uiToolNames.includes(name));
  if (notUiTools.length === named.length) {
    // Grading these tools' content would pass without a UI tool ever answering.
    return skippedResult(
      id,
      "could-not-run",
      `${quoted(notUiTools)} ${notUiTools.length === 1 ? "is not a UI tool" : "are not UI tools"} on this server, so no UI tool's result was seen. Pick a tool that links a UI resource: ${quoted(uiToolNames)}.`,
      { toolCalls: named, uiTools: uiToolNames },
    );
  }

  const violations: string[] = [];
  const unrun: string[] = [];
  const checked: Array<{ toolName: string; contentItems: number }> = [];
  let loginRefusal: { error: unknown } | undefined;
  for (const { toolName, result, error } of outcomes) {
    if (error !== undefined) {
      // A 401 on the call itself arrives as a transport error, not as the
      // connection's auth error. It stops only this tool's grade: an empty
      // result another UI tool already returned is still a violation.
      if (isAuthorizationRefusal(error) || isUnauthorized401(error)) {
        loginRefusal ??= { error };
        continue;
      }
      unrun.push(`Calling "${toolName}" failed: ${errorMessage(error)}`);
      continue;
    }
    if (!isPlainObject(result)) {
      unrun.push(`"${toolName}" returned no result object`);
      continue;
    }
    if (
      typeof result.resultType === "string" &&
      result.resultType !== "complete"
    ) {
      unrun.push(
        `"${toolName}" answered ${result.resultType} instead of a finished result`,
      );
      continue;
    }
    if (result.isError === true) {
      unrun.push(
        `"${toolName}" returned an error result (isError: true), so its normal result was not seen. Give arguments the tool accepts.`,
      );
      continue;
    }
    if (!("content" in result)) {
      violations.push(`Tool ${toolName} returned a result with no content`);
    } else if (!Array.isArray(result.content)) {
      violations.push(
        `Tool ${toolName} returned content that is not an array`,
      );
    } else if (result.content.length === 0) {
      violations.push(`Tool ${toolName} returned an empty content array`);
    } else {
      checked.push({ toolName, contentItems: result.content.length });
    }
  }

  const details = {
    ...(checked.length > 0 ? { checkedTools: checked } : {}),
    ...(notUiTools.length > 0 ? { notUiTools } : {}),
  };
  const durationMs = Date.now() - startedAt;
  if (violations.length > 0) {
    return failedResult(
      id,
      durationMs,
      violations.length === 1
        ? `${violations[0]}. A UI tool must still return at least one content item.`
        : `${violations.length} UI tool results have no content. A UI tool must still return at least one content item.`,
      { violations, ...details },
    );
  }
  if (loginRefusal) {
    return loginSkip(id, credentials, loginRefusal.error);
  }
  if (unrun.length > 0 || checked.length === 0) {
    return skippedResult(
      id,
      "could-not-run",
      unrun.length > 0
        ? unrun.join("; ")
        : "No UI tool call was made, so no UI tool's result was seen",
      details,
    );
  }
  return passedResult(id, durationMs, details);
}
