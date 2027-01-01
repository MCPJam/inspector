import { z } from "zod";
import { MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE } from "../../shared/mcp-queue-wait.js";
import { HOSTED_MODE } from "../config.js";
import { logger } from "./logger.js";
import { abortableSleep } from "./run-supervisor/backoff.js";
import { withDeadline } from "./run-supervisor/deadline.js";
import {
  currentQueueWaitSignal,
  notifyQueueWaitEnter,
  notifyQueueWaitExit,
} from "./run-supervisor/pausable-deadline.js";
import { retryAfterMsOf } from "./run-supervisor/retry.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "../services/service-credential.js";

export interface McpAdmissionCoordinator {
  /** `reserved: true` means this request already holds a slot; `maxWaitMs`
   * is how much longer it can wait for one. */
  admit(
    signal?: AbortSignal,
    request?: { reserved: boolean; maxWaitMs: number },
  ): Promise<{
    allowed: boolean;
    retryAfterMs: number;
    reason: string;
    /** The request now holds a slot and must not take another. */
    reserved?: boolean;
  }>;
  report(observation: { status: number; retryAfterMs?: number }): Promise<void>;
}

export type McpAdmissionErrorCode =
  | "mcp_admission_unavailable"
  | "mcp_admission_queue_full"
  | "mcp_admission_wait_exhausted";

export class McpAdmissionError extends Error {
  readonly name = "McpAdmissionError";
  constructor(readonly code: McpAdmissionErrorCode) {
    // Do not inherit a transport error's retryable wording. These failures
    // occurred before dispatch (or while recording pressure), not at the MCP.
    super(
      code === "mcp_admission_wait_exhausted"
        ? MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE
        : `MCP request admission stopped (${code})`,
    );
  }
}

// Bound waiting work across managers in this worker. Shared pacing/cooldowns
// live in Convex; this map is only the local memory-pressure guard.
const pendingByKey = new Map<string, number>();
/** How long an unscoped (pilot) request may wait for admission. */
const PILOT_WAIT_BUDGET_MS = 60_000;
/** A Swarm request may wait at least as long as a pilot request. */
const SWARM_MIN_QUEUE_MS = PILOT_WAIT_BUDGET_MS;
/** The backend reserves slots at most ten minutes ahead. */
const SWARM_MAX_QUEUE_MS = 10 * 60_000;
/** Requests that may wait in line for one server account at the set rate. */
const SWARM_QUEUED_SLOTS = 16;
/** Time kept back from a reservation for the admission call itself. */
const ADMIT_ALLOWANCE_MS = 1_000;

export type SwarmMcpTrafficScope = {
  swarmRunId: string;
  swarmGeneration?: number;
  connectionId?: string;
  requestsPerMinute?: number;
};

/**
 * How long a Swarm request may wait for its turn. The connection's hard
 * timeout grows by this much (`admissionWaitMs`), so time spent waiting never
 * comes out of the host's own timeout for the call. A low rate queues longer
 * instead of failing the call, as long as the line stays short.
 */
export function swarmQueueBudgetMs(requestsPerMinute?: number): number {
  if (!requestsPerMinute) return SWARM_MIN_QUEUE_MS;
  return Math.min(
    SWARM_MAX_QUEUE_MS,
    Math.max(
      SWARM_MIN_QUEUE_MS,
      Math.ceil((SWARM_QUEUED_SLOTS * 60_000) / requestsPerMinute),
    ),
  );
}

export const swarmMcpTrafficByManager = new WeakMap<
  object,
  ReadonlyMap<string, SwarmMcpTrafficScope>
>();

async function readPostMessage(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{
  method?: unknown;
  id?: unknown;
  params?: { requestId?: unknown };
} | null> {
  let body = init?.body;
  if (body == null && input instanceof Request) {
    try {
      body = await input.clone().text();
    } catch {
      // Keep normal admission when a used or unreadable body cannot be inspected.
    }
  }
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      /* Transport validates the body. */
    }
  }
  return null;
}

function isJsonRpcResponse(message: unknown): boolean {
  return (
    typeof message === "object" &&
    message !== null &&
    !Array.isArray(message) &&
    !("method" in message) &&
    ("result" in message || "error" in message)
  );
}

function requestId(value: unknown): string | number | undefined {
  return typeof value === "string" || typeof value === "number"
    ? value
    : undefined;
}

export function createMcpBackpressureFetch(options: {
  key: string;
  fetch: typeof fetch;
  coordinator: McpAdmissionCoordinator;
  jitter?: () => number;
  maxPending?: number;
  enabled?: () => boolean;
  /** The connection's hard timeout already allows `queueBudgetMs` of waiting. */
  swarm?: { queueBudgetMs: number };
  onWait?: (info: { reason: string; delayMs: number }) => void;
  onAdmitted?: (waitedMs: number) => void;
  onPressure?: (info: { status: number; retryAfterMs?: number }) => void;
}): typeof fetch {
  const enabled = options.enabled ?? (() => true);
  const queuedByRequestId = options.swarm
    ? new Map<string | number, AbortController>()
    : undefined;
  // A Swarm connection's hard timeout includes this budget, so a request that
  // waits for it still has the host's whole timeout once it is sent.
  const waitBudgetMs = options.swarm?.queueBudgetMs ?? PILOT_WAIT_BUDGET_MS;
  let feedbackFailed = false;
  const fetchWithPressure: typeof fetch = async (input, init) => {
    const response = await options.fetch(input, init);
    const retryAfterMs =
      response.status === 402 ? undefined : retryAfterMsOf({ response });
    if (
      enabled() &&
      ((response.status === 402 && options.swarm) ||
        response.status === 429 ||
        (response.status === 503 && retryAfterMs !== undefined))
    ) {
      const pressure = {
        status: response.status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
      options.onPressure?.(pressure);
      try {
        await options.coordinator.report(pressure);
      } catch {
        if (response.status === 402) {
          logger.warn(
            "[mcp.backpressure] could not record upstream payment refusal",
          );
          return response;
        }
        feedbackFailed = true;
        void response.body?.cancel().catch(() => undefined);
        throw new McpAdmissionError("mcp_admission_unavailable");
      }
    }
    return response;
  };
  return (async (input, init) => {
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (!enabled() || method.toUpperCase() !== "POST")
      return options.fetch(input, init);
    const message = await readPostMessage(input, init);
    // A reply to a server's request (elicitation, sampling) starts no work
    // upstream; holding it would stall the server's own call.
    if (isJsonRpcResponse(message)) return fetchWithPressure(input, init);
    if (message?.method === "notifications/cancelled") {
      const id = requestId(message.params?.requestId);
      const queued = id === undefined ? undefined : queuedByRequestId?.get(id);
      // Older Streamable HTTP clients cancel by notification. If the
      // request is still here, the server has never seen it.
      if (queued) {
        queued.abort();
        return new Response(null, { status: 202 });
      }
      return options.fetch(input, init);
    }
    const originalSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    originalSignal?.throwIfAborted();
    if (feedbackFailed)
      throw new McpAdmissionError("mcp_admission_unavailable");
    const pending = pendingByKey.get(options.key) ?? 0;
    if (pending >= (options.maxPending ?? 64))
      throw new McpAdmissionError("mcp_admission_queue_full");
    pendingByKey.set(options.key, pending + 1);
    let queued: AbortController | undefined;
    // A reply may reuse a client request's ID in the opposite direction.
    const id =
      typeof message?.method === "string" ? requestId(message.id) : undefined;
    if (queuedByRequestId && id !== undefined) {
      queued = new AbortController();
      queuedByRequestId.set(id, queued);
    }
    const waitSignal = currentQueueWaitSignal();
    const signals = [queued?.signal, originalSignal, waitSignal].filter(
      (s): s is AbortSignal => Boolean(s),
    );
    const signal =
      signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const startedAt = Date.now();
    const queueEndsAt = startedAt + waitBudgetMs;
    const deadline = withDeadline(
      signal ?? undefined,
      waitBudgetMs,
      "toolCall",
    );
    // A held slot is spent once the request fires, or voided by a cooldown.
    let holdsSlot = false;
    notifyQueueWaitEnter();
    try {
      while (enabled()) {
        deadline.signal.throwIfAborted();
        const decision = await options.coordinator.admit(
          deadline.signal,
          options.swarm
            ? {
                reserved: holdsSlot,
                maxWaitMs: Math.max(
                  0,
                  queueEndsAt - Date.now() - ADMIT_ALLOWANCE_MS,
                ),
              }
            : undefined,
        );
        deadline.signal.throwIfAborted();
        if (decision.allowed) break;
        holdsSlot = decision.reserved === true;
        // A reserved slot is this request's own time, so it fires then. Other
        // waits get positive jitter ONLY: Retry-After is a minimum.
        const reservedSlot = decision.reason === "reserved";
        const delayMs = reservedSlot
          ? decision.retryAfterMs
          : Math.max(25, decision.retryAfterMs) +
            (options.jitter ?? (() => Math.floor(Math.random() * 100)))();
        const now = Date.now();
        const until = now + delayMs;
        if (!Number.isFinite(delayMs) || until >= queueEndsAt)
          throw new McpAdmissionError("mcp_admission_wait_exhausted");
        options.onWait?.({ reason: decision.reason, delayMs });
        // Recheck the kill switch locally, without polling Convex early.
        while (enabled() && Date.now() < until) {
          deadline.signal.throwIfAborted();
          await abortableSleep(
            Math.min(250, until - Date.now()),
            deadline.signal,
          );
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof McpAdmissionError) throw error;
      throw new McpAdmissionError(
        deadline.signal.aborted
          ? "mcp_admission_wait_exhausted"
          : "mcp_admission_unavailable",
      );
    } finally {
      notifyQueueWaitExit();
      deadline.dispose();
      if (
        queuedByRequestId &&
        id !== undefined &&
        queuedByRequestId.get(id) === queued
      ) {
        queuedByRequestId.delete(id);
      }
      const remaining = (pendingByKey.get(options.key) ?? 1) - 1;
      if (remaining > 0) pendingByKey.set(options.key, remaining);
      else pendingByKey.delete(options.key);
    }
    signal?.throwIfAborted();
    options.onAdmitted?.(Date.now() - startedAt);
    // Exactly one upstream dispatch. Admission retries never replay this call.
    return fetchWithPressure(input, init);
  }) as typeof fetch;
}

const decisionSchema = z.object({
  allowed: z.boolean(),
  retryAfterMs: z.number().finite().nonnegative(),
  reason: z.enum(["ready", "pacing", "cooldown", "reserved"]),
  reserved: z.boolean().optional(),
});

/** Whether this Inspector can reach the shared admission coordinator. */
export function mcpAdmissionAvailable(): boolean {
  return Boolean(process.env.CONVEX_HTTP_URL && getServiceCredential());
}

export function hostedMcpBackpressureFetch(options: {
  fetch: typeof fetch;
  projectId: string;
  serverId: string;
  userId?: string | null;
  connectionId?: string;
  swarmRunId?: string;
  swarmGeneration?: number;
  /** For Swarm traffic: how long a request may wait, from `swarmQueueBudgetMs`. */
  queueBudgetMs?: number;
}): typeof fetch {
  const pilotEnabled = () =>
    HOSTED_MODE &&
    (process.env.MCPJAM_MCP_BACKPRESSURE_SERVER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .includes(options.serverId);
  const enabled = () => Boolean(options.swarmRunId) || pilotEnabled();
  if (!enabled()) return options.fetch;
  const endpoint = process.env.CONVEX_HTTP_URL;
  const serviceToken = getServiceCredential();
  if (!endpoint || !serviceToken || !options.userId)
    throw new McpAdmissionError("mcp_admission_unavailable");
  const scope = {
    projectId: options.projectId,
    serverId: options.serverId,
    userId: options.userId,
    ...(options.connectionId ? { connectionId: options.connectionId } : {}),
    ...(options.swarmRunId
      ? { swarmRunId: options.swarmRunId, swarmGeneration: options.swarmGeneration }
      : {}),
  };
  const request = async (
    action: "admit" | "report",
    extra: object,
    signal?: AbortSignal,
  ) => {
    const deadline = withDeadline(signal, 5_000, "toolCall");
    try {
      const response = await fetch(
        `${endpoint}/internal/mcp-backpressure/${action}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [INSPECTOR_SERVICE_TOKEN_HEADER]: serviceToken,
          },
          body: JSON.stringify({
            ...scope,
            ...(options.swarmRunId ? { includePilot: pilotEnabled() } : {}),
            ...extra,
          }),
          signal: deadline.signal,
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new McpAdmissionError("mcp_admission_unavailable");
      }
      return await response.json();
    } finally {
      deadline.dispose();
    }
  };
  return createMcpBackpressureFetch({
    key: options.swarmRunId
      ? JSON.stringify([
          options.swarmRunId,
          options.serverId,
          options.connectionId,
        ])
      : options.serverId,
    fetch: options.fetch,
    enabled,
    ...(options.swarmRunId
      ? {
          swarm: {
            queueBudgetMs: options.queueBudgetMs ?? swarmQueueBudgetMs(),
          },
        }
      : {}),
    coordinator: {
      admit: async (signal, admission) =>
        decisionSchema.parse(
          await request(
            "admit",
            admission
              ? {
                  maxWaitMs: admission.maxWaitMs,
                  ...(admission.reserved ? { reserved: true } : {}),
                }
              : {},
            signal,
          ),
        ),
      report: async (pressure) => {
        z.object({ recorded: z.boolean() }).parse(
          await request("report", pressure),
        );
      },
    },
    onWait: (info) =>
      logger.info("[mcp.backpressure] waiting", {
        serverId: options.serverId,
        swarmRunId: options.swarmRunId,
        ...info,
      }),
    onAdmitted: (waitedMs) =>
      logger.info("[mcp.backpressure] admitted", {
        serverId: options.serverId,
        waitedMs,
      }),
    onPressure: (info) =>
      logger.info("[mcp.backpressure] upstream pressure", {
        serverId: options.serverId,
        swarmRunId: options.swarmRunId,
        ...info,
      }),
  });
}
