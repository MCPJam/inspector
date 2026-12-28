/**
 * A web client turn's own tool calls, raw, as the forwarding endpoint passes
 * them: what the turn's cards, trace and transcript show, with the real
 * arguments and results.
 *
 * The endpoint runs in the turn's process, so it hands each call it forwards
 * under `web-client:<turnId>`, and the answer to it, straight to the turn,
 * unredacted. Logs keep the recorder's redacted frames. A call outside any
 * turn goes to Logs only, never to a turn's cards.
 *
 * On the hosted plane the vendor's request can land on another replica. The
 * turn then reads that replica's frames from the shared RPC-log sink, which
 * are redacted and capped at 16 KB per frame. A call read there is marked
 * `inexactArguments`: shown and counted as a call, its arguments never
 * graded. An answer cut short there is marked `truncated`, which leaves the
 * call's arguments as they were.
 */
import { isTruncatedRpcPayload } from "../../../shared/rpc-log-truncation.js";
import {
  isRpcLogSinkConfigured,
  readCrossInstanceRpcLogs,
  type RpcLogCursor,
} from "../../utils/harness/harness-rpc-log-sink.js";
import { logger } from "../../utils/logger.js";
import type { HarnessPolicyBlockRecord } from "../../utils/harness/harness-proxy-policy-enforcement.js";
import { ledgerEntryIdOfFrame, webClientScope } from "./forwarding-recorder.js";
import { answerId, isRecord } from "./forwarding-wire.js";

export type TurnCallEvent =
  | {
      type: "call";
      ledgerEntryId: string;
      serverId?: string;
      toolName: string;
      toolUseId?: string;
      arguments: unknown;
      at: number;
    }
  | {
      type: "outcome";
      ledgerEntryId: string;
      isError: boolean;
      result?: unknown;
      error?: unknown;
      at: number;
      /** Read back cut short from the shared sink: the answer is only partly here. */
      truncated?: true;
    };

export type TurnCallOutcome = Omit<Extract<TurnCallEvent, { type: "outcome" }>, "type" | "ledgerEntryId">;

export type TurnCall = Omit<Extract<TurnCallEvent, { type: "call" }>, "type"> & {
  outcome?: TurnCallOutcome;
  /**
   * Read back from the shared sink, which redacts every frame and caps it, so
   * these are not the arguments the server got: shown and counted as a call,
   * never argument-graded.
   */
  inexactArguments?: true;
};

/** A `tools/call` request as the turn's call, or undefined for any other message. */
export function turnCallOf(
  message: unknown,
  ledgerEntryId: string,
  serverId?: string,
): Extract<TurnCallEvent, { type: "call" }> | undefined {
  if (!isRecord(message) || message.method !== "tools/call") return undefined;
  const params = isRecord(message.params) ? message.params : {};
  const meta = isRecord(params._meta) ? params._meta : {};
  const toolUseId = meta["claudecode/toolUseId"];
  return {
    type: "call",
    ledgerEntryId,
    ...(serverId ? { serverId } : {}),
    toolName: typeof params.name === "string" ? params.name : "unknown",
    ...(typeof toolUseId === "string" && toolUseId ? { toolUseId } : {}),
    // A call cut to its envelope says so rather than show no arguments.
    arguments: params.arguments ?? (isTruncatedRpcPayload(params) ? { _truncated: true } : {}),
    at: Date.now(),
  };
}

/** The server's answer to a call, or undefined for any other message. */
export function turnOutcomeOf(
  message: unknown,
  ledgerEntryId: string,
): Extract<TurnCallEvent, { type: "outcome" }> | undefined {
  if (answerId(message) === undefined || !isRecord(message)) return undefined;
  const failed = "error" in message;
  return {
    type: "outcome",
    ledgerEntryId,
    // A tool's own failure is a result the server marked `isError`.
    isError: failed || (isRecord(message.result) && message.result.isError === true),
    ...(failed ? { error: message.error } : { result: message.result }),
    at: Date.now(),
  };
}

type Listener = (event: TurnCallEvent) => void;
const listeners = new Map<string, Set<Listener>>();

/** Hands a call or its answer to the turn, in this process. Never throws. */
export function publishTurnCall(turnId: string, event: TurnCallEvent): void {
  for (const listener of listeners.get(turnId) ?? []) {
    try {
      listener(event);
    } catch (error) {
      logger.warn("[web-clients] a turn's call listener failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function subscribeTurnCalls(turnId: string, listener: Listener): () => void {
  const set = listeners.get(turnId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(turnId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(turnId);
  };
}

/** Whether a frame from the sink was cut anywhere inside. */
function cutShort(value: unknown, budget = { nodes: 10_000 }): boolean {
  if (--budget.nodes < 0) return true;
  if (isTruncatedRpcPayload(value)) return true;
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some((child) => cutShort(child, budget));
}

/** The turn's calls, and how it stops reading them. */
export interface TurnCallWatch {
  calls(): TurnCall[];
  /** Stops after one last read of the sink, so another replica's late frames still count. */
  close(): Promise<void>;
}

const POLL_MS = 1_000;
/** The sink flushes each replica's frames within a second. */
const DRAIN_MS = 1_500;

export function watchTurnCalls(args: {
  turnId: string;
  serverIds: readonly string[];
  onUpdate?: (call: TurnCall) => void;
  pollMs?: number;
  drainMs?: number;
}): TurnCallWatch {
  const calls = new Map<string, TurnCall>();
  const early = new Map<string, TurnCallOutcome>();
  const apply = (event: TurnCallEvent, fromSink: boolean) => {
    const known = calls.get(event.ledgerEntryId);
    let next: TurnCall;
    if (event.type === "call") {
      // A raw copy is never replaced by one read back from the sink.
      if (known && (!known.inexactArguments || fromSink)) return;
      const outcome = known?.outcome ?? early.get(event.ledgerEntryId);
      early.delete(event.ledgerEntryId);
      next = {
        ledgerEntryId: event.ledgerEntryId,
        ...(event.serverId ? { serverId: event.serverId } : {}),
        toolName: event.toolName,
        ...(event.toolUseId ? { toolUseId: event.toolUseId } : {}),
        arguments: event.arguments,
        at: event.at,
        ...(outcome ? { outcome } : {}),
        ...(fromSink ? { inexactArguments: true } : {}),
      };
    } else {
      const outcome: TurnCallOutcome = {
        isError: event.isError,
        ...("error" in event ? { error: event.error } : { result: event.result }),
        at: event.at,
        ...(event.truncated ? { truncated: true } : {}),
      };
      if (!known) {
        early.set(event.ledgerEntryId, outcome);
        return;
      }
      if (known.outcome) return;
      // An answer cut short says nothing about the call's own arguments.
      next = { ...known, outcome };
    }
    calls.set(event.ledgerEntryId, next);
    args.onUpdate?.(next);
  };
  const unsubscribe = subscribeTurnCalls(args.turnId, (event) => apply(event, false));

  const polling = args.serverIds.length > 0 && isRpcLogSinkConfigured();
  let cursors: RpcLogCursor[] = [...new Set(args.serverIds)].map((serverId) => ({
    serverId,
    sinceMs: Date.now(),
    scopeId: webClientScope("", args.turnId),
  }));
  const seen = new Set<string>();
  const read = async () => {
    const page = await readCrossInstanceRpcLogs({ servers: cursors });
    for (const entry of page.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const ledgerEntryId = ledgerEntryIdOfFrame(entry.message);
      if (!ledgerEntryId) continue;
      if (entry.direction === "send") {
        const call = turnCallOf(entry.message, ledgerEntryId, entry.serverId);
        if (call) apply(call, true);
        continue;
      }
      const outcome = turnOutcomeOf(entry.message, ledgerEntryId);
      if (outcome) apply(cutShort(entry.message) ? { ...outcome, truncated: true } : outcome, true);
    }
    cursors = page.cursors;
    return page.entries.length;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const tick = async () => {
    await read();
    if (stopped) return;
    timer = setTimeout(tick, args.pollMs ?? POLL_MS);
    timer.unref?.();
  };
  if (polling) {
    timer = setTimeout(tick, args.pollMs ?? POLL_MS);
    timer.unref?.();
  }

  return {
    calls: () => [...calls.values()],
    async close() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (polling) {
        await new Promise((resolve) => setTimeout(resolve, args.drainMs ?? DRAIN_MS));
        // Until a read comes back empty, a few reads at most.
        for (let reads = 0; reads < 3 && (await read()) > 0; reads += 1);
      }
      unsubscribe();
    },
  };
}

/**
 * A ledger row as grading reads it: a refused call with why, or a call with
 * its state and the arguments the ledger kept, exact even when the frame was
 * redacted.
 */
export type TurnReceipt = {
  id: string;
  connectorId: string;
  toolName: string;
  toolUseId?: string;
  forwardedAt: string;
} & (
  | {
      state: "refused";
      reason: string;
      /** A policy denial's own reason and classification. */
      denial?: Pick<HarnessPolicyBlockRecord, "reason" | "classification">;
    }
  | {
      state: "forwarded" | "result" | "error" | "lost";
      settledAt?: string;
      arguments?: unknown;
      /** Kept as an upload the ledger never serves: unknown here. */
      argsInBlob?: true;
    }
);

export interface TurnReceiptReader {
  /**
   * The turn's whole ledger, or null when it can't be read: evidence
   * unavailable, never a turn with no calls. Never a partial page.
   */
  forTurn(turnId: string): Promise<readonly TurnReceipt[] | null>;
}
