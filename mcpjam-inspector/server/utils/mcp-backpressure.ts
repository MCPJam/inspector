import { z } from "zod";
import { HOSTED_MODE } from "../config.js";
import { logger } from "./logger.js";
import { abortableSleep } from "./run-supervisor/backoff.js";
import { withDeadline } from "./run-supervisor/deadline.js";
import { retryAfterMsOf } from "./run-supervisor/retry.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "../services/service-credential.js";

export interface McpAdmissionCoordinator {
  admit(
    signal?: AbortSignal,
    queue?: { maxWaitMs: number; reserved: boolean },
  ): Promise<{
    allowed: boolean;
    retryAfterMs: number;
    reason: string;
    reserved?: boolean;
  }>;
  report(observation: { status: number; retryAfterMs?: number }): Promise<void>;
}

export class McpAdmissionError extends Error {
  readonly name = "McpAdmissionError";
  constructor(
    readonly code:
      | "mcp_admission_unavailable"
      | "mcp_admission_queue_full"
      | "mcp_admission_wait_exhausted",
  ) {
    // Do not inherit a transport error's retryable wording. These failures
    // occurred before dispatch (or while recording pressure), not at the MCP.
    super(
      code === "mcp_admission_wait_exhausted"
        ? "The request was not sent because the MCP server wait exceeded the request budget."
        : `MCP request admission stopped (${code})`,
    );
  }
}

// Bound waiting work across managers in this worker. Shared pacing/cooldowns
// live in Convex; this map is only the local memory-pressure guard.
const pendingByKey = new Map<string, number>();
/** The least of a request's timeout left for the call once it is admitted. */
const MIN_CALL_WINDOW_MS = 5_000;

export type SwarmMcpTrafficScope = {
  swarmRunId: string;
  swarmGeneration?: number;
  connectionId?: string;
};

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
  swarm?: { requestTimeoutMs?: number };
  onWait?: (info: { reason: string; delayMs: number }) => void;
  onAdmitted?: (waitedMs: number) => void;
  onPressure?: (info: { status: number; retryAfterMs?: number }) => void;
}): typeof fetch {
  const enabled = options.enabled ?? (() => true);
  const queuedByRequestId = options.swarm
    ? new Map<string | number, AbortController>()
    : undefined;
  const waitBudgetMs = options.swarm ? 65_000 : 60_000;
  const requestTimeoutMs = options.swarm?.requestTimeoutMs;
  // The SDK's request timer is already running. A wait must leave the call
  // itself time to finish, or a side-effecting tools/call could reach the
  // server and then time out here, and the agent might retry it.
  const requestWaitBudgetMs = Math.min(
    waitBudgetMs,
    requestTimeoutMs === undefined
      ? Infinity
      : Math.max(
          0,
          requestTimeoutMs -
            Math.max(MIN_CALL_WINDOW_MS, Math.ceil(requestTimeoutMs / 4)),
        ),
  );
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
    const signal =
      queued && originalSignal
        ? AbortSignal.any([queued.signal, originalSignal])
        : (queued?.signal ?? originalSignal);
    const startedAt = Date.now();
    // A notification such as notifications/initialized has no RPC timer.
    const rpcTimeoutMs = id === undefined ? undefined : requestTimeoutMs;
    const queueEndsAt =
      startedAt + (id === undefined ? waitBudgetMs : requestWaitBudgetMs);
    // Check admission before applying the shorter budget for queueing.
    const initialDeadline = withDeadline(
      signal ?? undefined,
      Math.min(waitBudgetMs, rpcTimeoutMs ?? Infinity),
      "toolCall",
    );
    let deadline = initialDeadline;
    let reserved = false;
    try {
      while (enabled()) {
        deadline.signal.throwIfAborted();
        const decision = await options.coordinator.admit(
          deadline.signal,
          options.swarm
            ? { maxWaitMs: Math.max(0, queueEndsAt - Date.now()), reserved }
            : undefined,
        );
        deadline.signal.throwIfAborted();
        const now = Date.now();
        if (deadline !== initialDeadline && now >= queueEndsAt)
          throw new McpAdmissionError("mcp_admission_wait_exhausted");
        if (decision.allowed) break;
        reserved = decision.reserved === true;
        // Reserved slots are already staggered. Jitter shared retries only.
        const delayMs =
          decision.reason === "reserved"
            ? decision.retryAfterMs
            : Math.max(25, decision.retryAfterMs) +
              (options.jitter ?? (() => Math.floor(Math.random() * 100)))();
        const until = now + delayMs;
        if (!Number.isFinite(delayMs) || until >= queueEndsAt)
          throw new McpAdmissionError("mcp_admission_wait_exhausted");
        if (deadline === initialDeadline) {
          initialDeadline.dispose();
          deadline = withDeadline(
            signal ?? undefined,
            queueEndsAt - now,
            "toolCall",
          );
        }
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
  requestTimeoutMs?: number;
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
      ? { swarm: { requestTimeoutMs: options.requestTimeoutMs } }
      : {}),
    coordinator: {
      admit: async (signal, queue) =>
        decisionSchema.parse(
          await request(
            "admit",
            queue
              ? {
                  maxWaitMs: queue.maxWaitMs,
                  ...(queue.reserved ? { reserved: true } : {}),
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
