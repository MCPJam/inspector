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

/*
 * Placeholder copy, here and in this file's other messages: the UI document
 * for held connector sets gives the final wording. The front desk is off by
 * default, so no one sees these strings until then.
 */

/** Who holds the set, as a run's message names them. */
function holderName(runId: string | undefined) {
  if (!runId) return "Another run";
  return runId === "playground" ? "A Playground chat" : `Run ${runId}`;
}

/** How long the set has been held, in words. */
export function heldFor(since: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 120) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  return `${Math.floor(minutes / 60)} hours`;
}

function grantMessage(answer: GrantFailure, now: number) {
  switch (answer.outcome) {
    case "ended":
      return "This attempt's hold on its connectors ended before the turn finished. Start the run again.";
    case "unsupported":
      return answer.reason === "deadline_passed"
        ? "This run ran out of time before its connectors were free. Start the run again."
        : "MCPJam can't reserve this run's servers on this account. Check the run's client, account and servers, then start it again.";
    case "wait": {
      if (answer.reason === "account_not_signed_in")
        return "The run's account is signed out. Sign it in again, then send again.";
      if (answer.reason === "runner_unavailable")
        return "No browser is free for this run. Send again in a few minutes.";
      const { holding } = answer;
      const account = answer.reason === "account_busy";
      const what = account ? "this account" : "these connectors";
      if (!holding) return `Another run is using ${what}. Send again when it finishes.`;
      const holder = holderName(holding.runId);
      const time = heldFor(holding.since, now);
      return holding.status === "held"
        ? `${holder} has held ${what} for ${time} because its send was never confirmed. Ask a project admin to release ${account ? "it" : "them"}, then send again.`
        : `${holder} has been using ${what} for ${time}. Send again when it finishes.`;
    }
  }
}

/** Why the front desk gave the turn no lease; its message says what to do next. */
export function grantError(answer: GrantFailure, now = Date.now()) {
  return new RealUiError({
    kind: "grant_refused",
    step: "connector",
    message: grantMessage(answer, now),
  });
}

type Granted = Extract<LeaseAnswer, { outcome: "granted" }>;
export type KeptLease = ReturnType<typeof keptTurnLease>;
export type ReleaseOutcome = Awaited<ReturnType<TurnLease["release"]>>;

/**
 * One lease for every try of a turn. Each try asks with the turn's attempt
 * id, so the front desk answers with the lease an earlier try took, and the
 * try goes on under it and its send journal: after a confirmed send it
 * resumes the chat rather than send again. The lease renews between tries
 * and is released once, after the last.
 */
export function keptTurnLease(desk: FrontDesk, deadlineAt: number) {
  let kept: TurnLease | undefined;
  let released: Promise<ReleaseOutcome> | undefined;
  return {
    desk,
    /** The same on every try's request, so a repeated request matches. */
    deadlineAt,
    /** This try's lease: an earlier try's, granted again, or a new one. */
    take(
      request: LeaseRequest,
      answer: Granted,
      connectors: ReadonlyMap<string, string>,
    ): TurnLease {
      if (kept?.resumes(answer, connectors)) return kept;
      kept?.stop();
      kept = startTurnLease(desk, request, answer, connectors);
      kept.start();
      return kept;
    },
    /** Releases the lease the last try took, once. */
    release(): Promise<ReleaseOutcome> {
      released ??=
        kept?.release() ?? Promise.resolve<ReleaseOutcome>("released");
      return released;
    },
  };
}

export function startTurnLease(
  desk: FrontDesk,
  input: LeaseRequest,
  answer: Granted,
  connectors: ReadonlyMap<string, string>,
) {
  const { leaseId, generation } = answer.lease;
  let expiresAt = answer.lease.expiresAt;
  const lost = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether `grant` gives this turn the connectors it asked for, as it asked. */
  function matches(
    grant: Granted["lease"],
    onConnectors: ReadonlyMap<string, string>,
  ) {
    const byServer = new Map(
      input.servers.map((server) => [server.serverId, server.approval]),
    );
    const { holds } = grant;
    return (
      Boolean(grant.leaseId) &&
      Number.isFinite(grant.expiresAt) &&
      grant.webAccountId === input.webAccountId &&
      holds.length === onConnectors.size &&
      holds.length === byServer.size &&
      new Set(holds.map((h) => h.connectorId)).size === holds.length &&
      holds.every(
        (h) =>
          onConnectors.get(h.connectorId) === h.serverId &&
          isDeepStrictEqual(byServer.get(h.serverId), h.approval),
      )
    );
  }
  function mismatch() {
    return new RealUiError({
      kind: "driver",
      step: "connector",
      message: "The session grant did not match this turn.",
    });
  }
  const warn = (what: string, error: unknown) =>
    logger.warn(`[web-clients] ${what}`, {
      leaseId,
      message: error instanceof Error ? error.message : String(error),
    });
  /** Stops renewing: the lease ended, or this process lets go of it. */
  function stop() {
    closed = true;
    clearTimeout(timer);
  }
  const journal = leaseJournal(desk.journal, leaseId, assertActive);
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
          .catch((error: unknown) => {
            clearTimeout(timer);
            warn("the lease could not be renewed", error);
            expire();
          });
      },
      Math.max(1, Math.floor(remaining / 2)),
    );
  }
  return {
    signal: lost.signal,
    journal: {
      ...journal,
      // Settling a send not_sent ends its lease: a later try needs a new one.
      async notSent(sendKey: string) {
        await journal.notSent?.(sendKey);
        stop();
      },
    },
    calls: () => desk.calls.forTurn({ leaseId, generation }, input.turnId),
    assertActive,
    stop,
    start() {
      if (!matches(answer.lease, connectors)) throw mismatch();
      assertActive();
      schedule();
    },
    /** Whether `again` grants this lease, still live, to a later try on `onConnectors`. */
    resumes(again: Granted, onConnectors: ReadonlyMap<string, string>) {
      const { lease } = again;
      if (
        lease.leaseId !== leaseId ||
        lease.generation !== generation ||
        closed ||
        lost.signal.aborted
      )
        return false;
      if (!matches(lease, onConnectors)) throw mismatch();
      return true;
    },
    async release() {
      stop();
      try {
        return await desk.release(leaseId);
      } catch (error) {
        warn("lease release could not be confirmed", error);
        return "unknown" as const;
      }
    },
  };
}
