/**
 * A `toolCall` step that names an `entrypoint`: instead of calling the tool
 * with arguments, the run's client opens the App from its App sidebar
 * (`global`) or conversation panel (`thread`), through the same launcher a
 * person clicks in the run's client workspace. The step passes only once the
 * App is mounted, so a later `interact` step or widget check on `toolName`
 * finds it.
 *
 * The result has the pinned call's shape, so both step handlers record the
 * open exactly as they record a pinned call: the transcript pair, the tool
 * call, its result for grading and any tool error.
 */
import { isToolPolicyBlockResult } from "@mcpjam/sdk/contract";
import type { ToolErrorRecord } from "@/shared/eval-matching";
import type { ToolCallStep } from "@/shared/steps";
import type { BrowserSessionContext, OpenedAppCall } from "../browser-session-context";
import { RunAppOpenError } from "../run-app-catalog";
import { scrubCaseSecrets, withToolCallScope } from "./input-answers.js";
import {
  extractResultText,
  runPinnedTurn,
  scriptedCallQuestions,
  type PinnedTurnResult,
  type RunPinnedTurnParams,
} from "./pinned-turn.js";

export type AppEntrypoint = NonNullable<ToolCallStep["entrypoint"]>;

/** Where the client opens an App from, as a sentence names it. */
const FROM: Record<AppEntrypoint, string> = {
  global: "from the sidebar",
  thread: "from the conversation panel",
};

export const WORKSPACE_UNAVAILABLE =
  "Could not open the client workspace for this iteration.";

function noAppToOpen(tool: string, server: string, entrypoint: AppEntrypoint): string {
  return `${tool} on ${server} has no App to open ${FROM[entrypoint]}. Choose a tool that lists one.`;
}

export type ToolCallTurnParams = RunPinnedTurnParams & {
  entrypoint?: AppEntrypoint;
  browser: Pick<BrowserSessionContext, "renderPinnedToolResult" | "appCatalog" | "openApp">;
};

/** A `toolCall` step's turn: opened from its entry point when it names one, otherwise called. */
export function runToolCallTurn(params: ToolCallTurnParams): Promise<PinnedTurnResult> {
  const { entrypoint, resolvedServerKey } = params;
  // A server the run hasn't connected is the same setup failure either way.
  return entrypoint && resolvedServerKey
    ? openAppTurn(params, entrypoint, resolvedServerKey)
    : runPinnedTurn(params);
}

async function openAppTurn(
  { pinned, browser, expectedQuestions }: ToolCallTurnParams,
  entrypoint: AppEntrypoint,
  serverId: string,
): Promise<PinnedTurnResult> {
  const tool = pinned.toolName;
  const catalog = browser.appCatalog;
  const row = catalog?.servers.find((item) => item.serverId === serverId);
  const server = row?.name ?? pinned.serverName;
  const failed = (message: string): PinnedTurnResult => ({
    toolCall: null,
    declaredServerKey: serverId,
    iterationError: message,
    summary: message,
  });
  if (!catalog) return failed(WORKSPACE_UNAVAILABLE);
  const couldNotOpen = (detail: string) =>
    `Could not open ${tool} on ${server} ${FROM[entrypoint]}. ${detail}`;
  if (row?.failed) return failed(couldNotOpen("MCPJam could not list the server's Apps. Check that the server is reachable."));
  if (!row?.entries.some((entry) => entry.kind === entrypoint && entry.toolName === tool)) {
    return failed(noAppToOpen(tool, server, entrypoint));
  }

  const opened: { call?: OpenedAppCall; mountedId?: string; error?: unknown } = {};
  const questions = scriptedCallQuestions(tool, expectedQuestions);
  try {
    opened.mountedId = await withToolCallScope(
      { tool, serverId, raw: true, ...questions.scope },
      () => browser.openApp(
        { kind: "open-app", serverId, toolName: tool, entrypoint },
        (made) => { opened.call = made; },
      ),
    );
  } catch (error) {
    opened.error = error;
  }
  const { call } = opened;
  const toolCallId = call?.toolCallId ?? opened.mountedId;

  // A blocked call never ran, so it is no call, as a pinned call's isn't.
  const ran = call && !isToolPolicyBlockResult(call.result);
  const result = call?.error !== undefined
    ? { error: errorText(call.error), kind: "protocol-error" }
    : call?.result;
  const toolError: ToolErrorRecord | undefined = call?.error !== undefined
    ? { toolName: tool, kind: "protocol-error", message: errorText(call.error) }
    : isErrorResult(call?.result)
      ? { toolName: tool, kind: "content-error", message: extractResultText(call?.result) }
      : undefined;
  const failure = "error" in opened
    ? couldNotOpen(openFailureDetail(opened.error, call))
    : questions.failure();
  const summary = failure ?? `Opened ${tool} ${FROM[entrypoint]}`;
  return {
    toolCall: ran ? { toolName: tool, arguments: call?.arguments ?? {} } : null,
    declaredServerKey: serverId,
    ...(toolCallId ? { toolCallId } : {}),
    // The run shows and records a sent secret's placeholder; grading reads the result as returned.
    ...(result !== undefined ? { toolResult: scrubCaseSecrets(result), gradedResult: result } : {}),
    ...(toolError ? { toolResultIsError: true, toolError: scrubCaseSecrets(toolError) } : {}),
    ...(failure ? { iterationError: scrubCaseSecrets(failure) } : {}),
    summary: scrubCaseSecrets(summary),
  };
}

function openFailureDetail(error: unknown, call: OpenedAppCall | undefined): string {
  if (call?.error !== undefined) return `Its tool call failed: ${errorText(call.error)}`;
  if (error instanceof RunAppOpenError) return error.message;
  return "This App entry point is unavailable.";
}

function isErrorResult(result: unknown): boolean {
  return typeof result === "object" && result !== null && "isError" in result && result.isError === true;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
