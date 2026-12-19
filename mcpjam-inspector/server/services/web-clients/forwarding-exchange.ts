import { logger } from "../../utils/logger.js";
import type { UpstreamTarget } from "./connectors.js";
import { connectorTag } from "./forwarding-recorder.js";
import { answerId, isRecord, type RpcId } from "./forwarding-wire.js";
import {
  hashPayload,
  type DurableToolCallLedger,
  type LedgerState,
  type ToolCallLedger,
} from "./tool-call-ledger.js";

export function trackExchange(
  connectorId: string,
  target: UpstreamTarget,
  ledger: ToolCallLedger,
  durableLedger?: Pick<DurableToolCallLedger, "settle">,
) {
  type Outcome = Parameters<ToolCallLedger["settle"]>[1];
  const outcomeOf = (
    state: Exclude<LedgerState, "forwarded">,
    upstreamStatus?: number,
    resultHash?: string,
  ): Outcome => ({
    state,
    ...(upstreamStatus ? { upstreamStatus } : {}),
    ...(resultHash ? { resultHash } : {}),
  });
  /** A call sent on and not settled yet, with the answer seen for it if the ledger refused that. */
  type Pending = { entryId: string; durableId?: string; seen?: Outcome };
  const warn = (what: string, error: unknown) =>
    logger.warn(`[web-clients] ${what}`, {
      connector: connectorTag(connectorId),
      message: error instanceof Error ? error.message : String(error),
    });
  const release = () =>
    target
      .release?.()
      .catch((error: unknown) =>
        warn("the upstream connection was not released", error),
      );
  const settleDurable = (durableId: string | undefined, outcome: Outcome) => {
    // An unsettled record reads as ambiguous: the safe direction for recovery.
    if (durableId)
      durableLedger
        ?.settle(durableId, outcome)
        .catch((error: unknown) =>
          warn("a call was not settled durably", error),
        );
  };
  const pending = new Map<RpcId, Pending>();
  /** Whether the ledger here took the outcome. */
  const settle = (call: Pending, outcome: Outcome): boolean => {
    let recorded = true;
    try {
      ledger.settle(call.entryId, outcome);
    } catch (error) {
      recorded = false;
      warn("a forwarded call could not be settled", error);
    }
    // The durable copy keeps its first outcome, so it is sent only that one.
    settleDurable(call.durableId, outcome);
    call.durableId = undefined;
    return recorded;
  };
  let finished = false;
  const finish = (state: "lost" | "error", upstreamStatus?: number) => {
    if (finished) return;
    finished = true;
    // An answer the ledger refused earlier is offered again before "lost".
    for (const call of pending.values())
      settle(call, call.seen ?? outcomeOf(state, upstreamStatus));
    pending.clear();
    void release();
  };

  function receive(message: unknown, status: number) {
    const id = answerId(message);
    const call = id === undefined ? undefined : pending.get(id);
    if (id === undefined || call === undefined || !isRecord(message)) return;
    const failed = "error" in message;
    call.seen ??= outcomeOf(
      failed ? "error" : "result",
      status,
      hashPayload(failed ? message.error : message.result),
    );
    // Only once the ledger took it: the exchange's end offers it again.
    if (settle(call, call.seen)) pending.delete(id);
  }
  function refuse(durableIds: readonly (string | undefined)[]) {
    const settling = new Set(
      Array.from(pending.values(), (call) => call.durableId),
    );
    finish("error");
    for (const durableId of durableIds)
      if (!settling.has(durableId))
        settleDurable(durableId, { state: "error" });
  }
  function track(id: RpcId, entryId: string, durableId?: string) {
    pending.set(id, { entryId, durableId });
  }
  return { receive, refuse, track, finish };
}
