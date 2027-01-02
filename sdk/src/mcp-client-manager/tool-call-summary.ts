/**
 * What one tool call cost: how long a server's question waited on a person,
 * how many `tools/call` requests it took, the access-token refreshes it
 * waited on and, when the server answered with a task, which task and its
 * status. The manager meters each call it makes
 * through a tool closure, keeps the totals by tool call id, and a tool span
 * reads them through the tool's `_mcpCallFacts` ({@link toolCallSpanFields}).
 */

import type {
  AuthRefreshSpanField,
  McpCallSpanFields,
} from "@mcpjam/evaluators/internal/eval-reporting-types";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { isDeclinedRefresh } from "./auth-provider-recovery.js";
import { mcpSessionHash } from "./mcp-call-target.js";
import type { ToolTaskSeamOptions } from "./tool-task-seam.js";

export interface ToolCallSummary {
  requestCount: number;
  /** Absent when no question was charged to the call. */
  userWaitMs?: number;
  /** The raw id never leaves the process: spans get its hash. */
  task?: { id: string; status?: string };
  /** Absent when the call waited on no access-token refresh. */
  authRefresh?: AuthRefreshSpanField;
}

export type ToolCallSummarySpanFields = Pick<
  McpCallSpanFields,
  "userWaitMs" | "mcpRequestCount" | "taskIdHash" | "taskStatus" | "authRefresh"
>;

type TaskStatus = NonNullable<McpCallSpanFields["taskStatus"]>;

/** The Tasks extension's statuses; MCPJam's own `unknown` is not one. */
const TASK_STATUSES: ReadonlySet<string> = new Set<TaskStatus>([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
  "expired",
]);

function isTaskStatus(status: string | undefined): status is TaskStatus {
  return status !== undefined && TASK_STATUSES.has(status);
}

/** Ended calls kept per manager, oldest first out; a running call stays. */
const LEDGER_CAP = 500;

/** The counts for one tool call. After `end()` it ignores further input. */
export class ToolCallMeter {
  private requestCount = 0;
  private readonly waits: Array<[number, number]> = [];
  private task: ToolCallSummary["task"];
  private refreshes?: AuthRefreshSpanField;
  /** Closers for open waits and open requests, run by `end()`. */
  private readonly open = new Set<() => void>();
  private ended = false;

  countRequest(): void {
    if (!this.ended) this.requestCount += 1;
  }

  /** The task the seam created, then each status its drive reads. */
  recordTask(id: string, status?: string): void {
    if (!this.ended) this.task = { id, ...(status ? { status } : {}) };
  }

  /** Overlapping waits count once. */
  addWait(startedAt: number, endedAt: number): void {
    if (!this.ended && endedAt >= startedAt) {
      this.waits.push([startedAt, endedAt]);
    }
  }

  /** Times `answer` until it settles or `signal` aborts, whichever is first. */
  async timeWait<T>(
    answer: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const started = Date.now();
    const close = this.whileOpen((at) => this.addWait(started, at));
    signal?.addEventListener("abort", close, { once: true });
    if (signal?.aborted) close();
    try {
      return await answer();
    } finally {
      signal?.removeEventListener("abort", close);
      close();
    }
  }

  /**
   * Times one access-token refresh the call waited on and passes its outcome
   * through. `false` (no refresh ran) and a declined refresh record nothing.
   * A rejection records `failed`, unless `signal` aborted: a refresh pending
   * when the call stopped, or when `end()` runs, records its time so far.
   */
  async timeAuthRefresh(
    refresh: Promise<boolean>,
    signal: AbortSignal
  ): Promise<boolean> {
    const started = Date.now();
    let outcome: "timed" | "failed" | "none" = "timed";
    const close = this.whileOpen((at) => {
      if (outcome !== "none") this.addRefresh(at - started, outcome);
    });
    try {
      const refreshed = await refresh;
      if (!refreshed) outcome = "none";
      return refreshed;
    } catch (error) {
      if (isDeclinedRefresh(error)) outcome = "none";
      else if (!signal.aborted) outcome = "failed";
      throw error;
    } finally {
      close();
    }
  }

  private addRefresh(ms: number, outcome: "timed" | "failed"): void {
    const { count = 0, ms: total = 0, failed } = this.refreshes ?? {};
    this.refreshes = {
      count: count + 1,
      ms: total + Math.max(0, ms),
      ...(failed || outcome === "failed" ? { failed: true as const } : {}),
    };
  }

  /**
   * Registers something `end()` must close; returns its idempotent closer.
   * `onClose` gets the time it closed.
   */
  whileOpen(onClose: (at: number) => void): () => void {
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      this.open.delete(close);
      onClose(Date.now());
    };
    if (this.ended) {
      done = true;
      return close;
    }
    this.open.add(close);
    return close;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** Closes open waits and this call's open requests, then stops counting. */
  end(): void {
    if (this.ended) return;
    for (const close of [...this.open]) close();
    this.ended = true;
  }

  summary(): ToolCallSummary {
    const task = this.task ? { task: this.task } : {};
    const refreshes = this.refreshes
      ? { authRefresh: { ...this.refreshes } }
      : {};
    if (this.waits.length === 0)
      return { requestCount: this.requestCount, ...task, ...refreshes };
    const sorted = [...this.waits].sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [start, end] = sorted[0]!;
    for (const [from, to] of sorted.slice(1)) {
      if (from > end) {
        total += end - start;
        [start, end] = [from, to];
      } else if (to > end) {
        end = to;
      }
    }
    total += end - start;
    return {
      requestCount: this.requestCount,
      userWaitMs: total,
      ...task,
      ...refreshes,
    };
  }
}

type OpenRequest = { meter?: ToolCallMeter; open: boolean };
type Question = { openedAt: number; candidates: OpenRequest[] };

/** What `ElicitationManager.observeWaits` reports. */
export interface QuestionObserver {
  questionOpened(serverId: string, token: symbol, at: number): void;
  questionClosed(token: symbol, at: number): void;
}

/**
 * The 2025 rule. An `elicitation/create` names no call, so it is charged to
 * the one metered `tools/call` request open on its server: at its close if
 * exactly one of the requests open when it opened is still open, or, when
 * the last of those closes first, to that one up to then. Otherwise it is
 * charged to none. A request with no meter (a Tools-tab call) is listed, so
 * it makes a question ambiguous, but is never charged.
 */
export class OpenToolRequests implements QuestionObserver {
  private readonly byServer = new Map<string, Set<OpenRequest>>();
  private readonly questions = new Map<symbol, Question>();

  /** Lists one request until its closer runs or its meter ends. */
  opened(serverId: string, meter?: ToolCallMeter): () => void {
    // An abandoned call's late request is not listed: nothing reads it.
    if (meter?.isEnded) return () => {};
    const request: OpenRequest = { meter, open: true };
    const open = this.byServer.get(serverId) ?? new Set();
    open.add(request);
    this.byServer.set(serverId, open);
    const onClose = (at: number) => {
      request.open = false;
      open.delete(request);
      if (open.size === 0) this.byServer.delete(serverId);
      this.requestClosed(request, at);
    };
    if (meter) return meter.whileOpen(onClose);
    let done = false;
    return () => {
      if (!done) onClose(Date.now());
      done = true;
    };
  }

  questionOpened(serverId: string, token: symbol, at: number): void {
    const candidates = [...(this.byServer.get(serverId) ?? [])];
    if (candidates.length > 0)
      this.questions.set(token, { openedAt: at, candidates });
  }

  questionClosed(token: symbol, at: number): void {
    const question = this.questions.get(token);
    if (!question) return;
    this.questions.delete(token);
    const stillOpen = question.candidates.filter((request) => request.open);
    if (stillOpen.length === 1)
      stillOpen[0]!.meter?.addWait(question.openedAt, at);
  }

  private requestClosed(request: OpenRequest, at: number): void {
    for (const [token, question] of this.questions) {
      if (!question.candidates.includes(request)) continue;
      if (question.candidates.some((candidate) => candidate.open)) continue;
      // The last candidate ended first: charge it up to now, then drop the
      // question, which bounds a handler that never settles.
      request.meter?.addWait(question.openedAt, at);
      this.questions.delete(token);
    }
  }
}

/** One manager's summaries by tool call id. Reads never delete. */
export class ToolCallLedger {
  private readonly meters = new Map<string, ToolCallMeter>();

  begin(toolCallId: string, meter: ToolCallMeter): void {
    this.meters.delete(toolCallId);
    this.meters.set(toolCallId, meter);
    // Only ended calls go: a running call's span has not read it yet.
    let excess = this.meters.size - LEDGER_CAP;
    for (const [id, entry] of this.meters) {
      if (excess <= 0) break;
      if (!entry.isEnded) continue;
      this.meters.delete(id);
      excess -= 1;
    }
  }

  /** Read while the call runs, a span gets the requests and waits so far. */
  read(toolCallId: string | undefined): ToolCallSummary | undefined {
    return toolCallId === undefined
      ? undefined
      : this.meters.get(toolCallId)?.summary();
  }
}

/**
 * Runs one tool closure under a fresh meter. The meter ends when `run`
 * settles, including when a host that suppresses cancellation abandons the
 * call at the abort, so the wait so far is charged before anyone reads it.
 */
export async function runMeteredToolCall(
  ctx: {
    ledger: ToolCallLedger;
    toolCallId?: string;
    tasks?: ToolTaskSeamOptions;
  },
  run: (
    meter: ToolCallMeter,
    tasks?: ToolTaskSeamOptions
  ) => Promise<CallToolResult>
): Promise<CallToolResult> {
  const meter = new ToolCallMeter();
  if (ctx.toolCallId !== undefined) ctx.ledger.begin(ctx.toolCallId, meter);
  try {
    return await run(meter, ctx.tasks && meterToolTasks(ctx.tasks, meter));
  } finally {
    meter.end();
  }
}

/**
 * Records the task as the seam creates it and as its drive reads it, never
 * from the result, whose `_meta` a server can write. Times an awaited task's
 * questions as the call's user wait.
 */
export function meterToolTasks(
  tasks: ToolTaskSeamOptions,
  meter: ToolCallMeter
): ToolTaskSeamOptions {
  const input = tasks.await?.input;
  const elicitation = input?.handlers.elicitation;
  const onState = tasks.await?.onState;
  return {
    ...tasks,
    onTaskCreated: (event) => {
      meter.recordTask(event.identity.taskId, event.status);
      return tasks.onTaskCreated(event);
    },
    ...(tasks.mode === "await"
      ? {
          await: {
            ...tasks.await,
            onState: (snapshot) => {
              meter.recordTask(snapshot.identity.taskId, snapshot.status);
              onState?.(snapshot);
            },
            ...(input && elicitation
              ? {
                  input: {
                    ...input,
                    handlers: {
                      ...input.handlers,
                      elicitation: (params, ctx) =>
                        meter.timeWait(
                          () => elicitation(params, ctx),
                          ctx.signal
                        ),
                    },
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * The summary span fields for a call through `tool`, or `{}` when the
 * manager did not meter it. The task id is hashed here, so no other code
 * sees it.
 */
export function toolCallSpanFields(
  tool: unknown,
  toolCallId: string | undefined,
  startedAt: number
): ToolCallSummarySpanFields {
  const reader =
    typeof tool === "object" && tool !== null
      ? (tool as { _mcpCallFacts?: unknown })._mcpCallFacts
      : undefined;
  if (typeof reader !== "function" || toolCallId === undefined) return {};
  const summary = (
    reader(toolCallId, startedAt) as { summary?: ToolCallSummary } | undefined
  )?.summary;
  if (!summary) return {};
  const fields: ToolCallSummarySpanFields = {
    mcpRequestCount: summary.requestCount,
  };
  if (summary.userWaitMs !== undefined) {
    // The span starts before the closure, so the wait fits inside it.
    fields.userWaitMs = Math.min(
      summary.userWaitMs,
      Math.max(0, Date.now() - startedAt)
    );
  }
  if (summary.authRefresh) fields.authRefresh = { ...summary.authRefresh };
  if (summary.task) {
    fields.taskIdHash = mcpSessionHash(summary.task.id);
    if (isTaskStatus(summary.task.status))
      fields.taskStatus = summary.task.status;
  }
  return fields;
}
