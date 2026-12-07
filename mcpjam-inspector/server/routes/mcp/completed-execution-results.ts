import type { ListToolsResult } from "@modelcontextprotocol/client";
import { describeError } from "@mcpjam/sdk";
import { Hono } from "hono";
import {
  connectionEffectiveAuth,
  readAuthChallenge,
  stampErrorAuthChallenge,
  toolResultAuthChallengeFields,
} from "../../utils/connection-effective-auth.js";
import {
  extractInsufficientScopeChallenge,
  jsonError,
  serializeMcpError,
} from "../../utils/mcp-error-serialize.js";
import { scrubDeliveredSecretsDeep } from "../../../shared/delivered-secret-registry.js";
import "../../types/hono";

export type TerminalExecutionResult =
  | { status: "completed"; result: ListToolsResult; durationMs: number }
  | {
      status: "failed";
      error: string;
      normalized: ReturnType<typeof describeError>;
      durationMs: number;
      authChallenge?: ReturnType<typeof readAuthChallenge>;
      insufficientScope?: ReturnType<typeof extractInsufficientScopeChallenge>;
    };

export type CompletedExecutionResult = {
  ownerSession: string;
  response:
    | TerminalExecutionResult
    | { status: "result_too_large"; maxBytes: number; durationMs: number };
  serverId: string;
  toolName: string;
};

export type FinishedExecutionContext = {
  id: string;
  ownerSession?: string;
  serverId: string;
  toolName: string;
  startedAtMs: number;
  executionFinished?: boolean;
  elicitationReturned?: boolean;
  responseInProgress?: boolean;
  resultDelivered?: boolean;
  finishedEventPublished?: boolean;
  finalResult?: ListToolsResult;
  finalError?: TerminalExecutionResult;
};

const RESULT_RETENTION_MS = 5 * 60 * 1000;
const MAX_RESULTS = 100;
export const MAX_RETAINED_RESULT_BYTES = 8 * 1024 * 1024;
type CachedResult = CompletedExecutionResult & {
  expiresAt: number;
  bytes: number;
};
const results = new Map<
  string,
  CachedResult
>();
let retainedBytes = 0;

function removeResult(executionId: string) {
  const entry = results.get(executionId);
  if (!entry) return;
  results.delete(executionId);
  retainedBytes -= entry.bytes;
}

function serializedBytes(value: unknown) {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function pruneExpiredResults(now = Date.now()) {
  for (const [executionId, entry] of results) {
    if (entry.expiresAt <= now) removeResult(executionId);
  }
}

export function storeCompletedExecutionResult(
  executionId: string,
  result: CompletedExecutionResult,
) {
  const now = Date.now();
  pruneExpiredResults(now);
  removeResult(executionId);
  const originalBytes = serializedBytes(result);
  const storedResult: CompletedExecutionResult =
    originalBytes > MAX_RETAINED_RESULT_BYTES
      ? {
          ownerSession: result.ownerSession,
          response: {
            status: "result_too_large",
            maxBytes: MAX_RETAINED_RESULT_BYTES,
            durationMs: result.response.durationMs,
          },
          serverId: "",
          toolName: "",
        }
      : result;
  const bytes = serializedBytes(storedResult);
  while (
    results.size >= MAX_RESULTS ||
    retainedBytes + bytes > MAX_RETAINED_RESULT_BYTES
  ) {
    const oldestExecutionId = results.keys().next().value;
    if (oldestExecutionId === undefined) break;
    removeResult(oldestExecutionId);
  }
  results.set(executionId, {
    ...storedResult,
    expiresAt: now + RESULT_RETENTION_MS,
    bytes,
  });
  retainedBytes += bytes;
}

export function getCompletedExecutionResult(
  executionId: string,
  ownerSession: string,
): CompletedExecutionResult | null {
  pruneExpiredResults();
  const entry = results.get(executionId);
  return entry?.ownerSession === ownerSession ? entry : null;
}

export function deleteCompletedExecutionResult(executionId: string) {
  removeResult(executionId);
}

export function serializeTerminalExecutionError(
  error: unknown,
  durationMs: number,
): TerminalExecutionResult {
  const details = serializeMcpError(error);
  const authChallenge = readAuthChallenge(error);
  const insufficientScope = extractInsufficientScopeChallenge(error);
  const response: TerminalExecutionResult = {
    status: "failed",
    error: String(details.message ?? error),
    normalized: describeError(error),
    durationMs,
    ...(authChallenge ? { authChallenge } : {}),
    ...(insufficientScope ? { insufficientScope } : {}),
  };
  return scrubDeliveredSecretsDeep(response);
}

export function publishFinishedExecution(
  context: FinishedExecutionContext,
  broadcast: (event: {
    type: "tool_execution_finished";
    executionId: string;
  }) => void,
) {
  if (
    !context.executionFinished ||
    !context.elicitationReturned ||
    context.responseInProgress ||
    context.resultDelivered ||
    context.finishedEventPublished
  ) {
    return;
  }
  context.finishedEventPublished = true;
  const response =
    context.finalError ??
    (context.finalResult
      ? {
          status: "completed" as const,
          result: context.finalResult,
          durationMs: Math.max(0, Date.now() - context.startedAtMs),
        }
      : undefined);
  if (context.ownerSession && response) {
    storeCompletedExecutionResult(context.id, {
      ownerSession: context.ownerSession,
      response,
      serverId: context.serverId,
      toolName: context.toolName,
    });
  }
  context.finalResult = undefined;
  context.finalError = undefined;
  broadcast({ type: "tool_execution_finished", executionId: context.id });
}

export function registerCompletedExecutionResultRoute(
  router: Hono,
  activeExecutions: ReadonlyMap<string, { ownerSession?: string }>,
) {
  router.get("/execution/:executionId/result", async (c) => {
    const { executionId } = c.req.param();
    const ownerSession = c.req.header("X-MCP-Tools-Session");
    if (!ownerSession)
      return c.json({ error: "Execution result not found" }, 404);

    const completed = getCompletedExecutionResult(executionId, ownerSession);
    if (!completed) {
      return activeExecutions.get(executionId)?.ownerSession === ownerSession
        ? c.json({ status: "pending" }, 202)
        : c.json({ error: "Execution result not found" }, 404);
    }
    if (completed.response.status !== "completed")
      return c.json(completed.response);

    try {
      const challenged = await toolResultAuthChallengeFields(
        c.mcpClientManager,
        completed.serverId,
        completed.toolName,
        completed.response.result,
      );
      return c.json({ ...completed.response, ...challenged });
    } catch (error) {
      stampErrorAuthChallenge(
        error,
        connectionEffectiveAuth(c.mcpClientManager, completed.serverId),
      );
      return jsonError(c, error, 500);
    }
  });
}
