import { isDeepStrictEqual } from "node:util";
import { EXECUTION_BUDGET_CEILINGS } from "@mcpjam/sdk/contract";
import { RealUiError } from "../../utils/harness/real-ui/page-module.js";
import { logger } from "../../utils/logger.js";
import {
  leaseJournal,
  type FrontDesk,
  type LeaseRequest,
  type LeaseAnswer,
} from "./front-desk.js";

export type TurnLease = ReturnType<typeof startTurnLease>;
export type GrantFailure = Exclude<LeaseAnswer, { outcome: "granted" }>;

/**
 * The longest a turn keeps its lease, an eval's held steps included: no eval
 * iteration or swarm session may run longer, so the turn and the steps it
 * keeps its page open for end inside it. Renewal keeps the lease only while
 * the turn runs; this bounds one that is never released.
 */
export const TURN_LEASE_MAX_MS = Math.max(
  EXECUTION_BUDGET_CEILINGS.evals.unitTimeoutMs,
  EXECUTION_BUDGET_CEILINGS.swarms.unitTimeoutMs,
);

/** The lease's deadline for a turn that started at `startedAt`. */
export function turnLeaseDeadline(startedAt: number): number {
  return startedAt + TURN_LEASE_MAX_MS;
}

export function grantError(answer: GrantFailure) {
  const message =
    answer.outcome === "wait" && answer.holding?.status === "held"
      ? "A previous send is still unsettled. Ask a project admin to review it."
      : answer.outcome === "wait"
        ? "The requested session is busy. Try again later."
        : "This attempt cannot start. Check the target and start a new run.";
  return new RealUiError({ kind: "turn_running", step: "connector", message });
}

export function startTurnLease(
  desk: FrontDesk,
  input: LeaseRequest,
  answer: Extract<LeaseAnswer, { outcome: "granted" }>,
  connectors: ReadonlyMap<string, string>,
) {
  const { leaseId, holds, webAccountId } = answer.lease;
  let expiresAt = answer.lease.expiresAt;
  const lost = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function expire() {
    lost.abort(
      new RealUiError({
        kind: "driver",
        step: "connector",
        message: "The session lease expired. Start another run.",
      }),
    );
  }
  function assertActive() {
    if (closed || Date.now() >= expiresAt) expire();
    lost.signal.throwIfAborted();
  }
  function schedule() {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return expire();
    timer = setTimeout(
      () => {
        timer = setTimeout(expire, Math.max(0, expiresAt - Date.now()));
        void desk
          .renew(leaseId)
          .then((next) => {
            if (closed || lost.signal.aborted) return;
            clearTimeout(timer);
            if (Date.now() >= expiresAt || !Number.isFinite(next.expiresAt))
              return expire();
            expiresAt = next.expiresAt;
            schedule();
          })
          .catch(() => {
            clearTimeout(timer);
            expire();
          });
      },
      Math.max(1, Math.floor(remaining / 2)),
    );
  }
  return {
    signal: lost.signal,
    journal: leaseJournal(desk.journal, leaseId, assertActive),
    calls: () => desk.calls.forTurn(leaseId, input.turnId),
    assertActive,
    start() {
      const byServer = new Map(
        input.servers.map((server) => [server.serverId, server.approval]),
      );
      if (
        !leaseId ||
        !Number.isFinite(expiresAt) ||
        webAccountId !== input.webAccountId ||
        holds.length !== connectors.size ||
        holds.length !== byServer.size ||
        new Set(holds.map((h) => h.connectorId)).size !== holds.length ||
        holds.some(
          (h) =>
            connectors.get(h.connectorId) !== h.serverId ||
            !isDeepStrictEqual(byServer.get(h.serverId), h.approval),
        )
      )
        throw new RealUiError({
          kind: "driver",
          step: "connector",
          message: "The session grant did not match this turn.",
        });
      assertActive();
      schedule();
    },
    async release() {
      closed = true;
      clearTimeout(timer);
      try {
        return await desk.release(leaseId);
      } catch {
        logger.warn("[web-clients] lease release could not be confirmed");
        return "unknown" as const;
      }
    },
  };
}
