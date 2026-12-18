import type {
  FrontDesk,
  Lease,
  SendRow,
} from "../../../services/web-clients/front-desk.js";
import { fixtureHolds } from "./fixture-holds.js";
import { FixtureClock } from "./scripted-client.js";

/** How long a fixture lease lives past its grant or last renewal. */
export const FIXTURE_LEASE_TTL_MS = 1000;

/**
 * A front desk in memory, on its own clock unless `realTime`: a test that
 * drives a real page keeps the desk's time with the turn's.
 */
export function fixtureDesk(options: { realTime?: boolean } = {}) {
  const { gate, holds, ledger, rows } = fixtureHolds();
  const clock = new FixtureClock();
  const now = () => (options.realTime ? Date.now() : clock.now().getTime());
  const leases = new Map<string, Lease>();
  // As the backend does, no grant or renewal outlasts the request's deadline.
  const deadlines = new Map<string, number>();
  const expiry = (id: string, at: number) =>
    Math.min(deadlines.get(id) ?? at, at + FIXTURE_LEASE_TTL_MS);
  // A repeated request is answered by its attempt's lease, as on the backend.
  const attempts = new Map<string, { leaseId: string; request: string }>();
  const sends = new Map<string, SendRow>();
  const key = (leaseId: string, sendKey: string) =>
    JSON.stringify([leaseId, sendKey]);
  let next = 0;
  let rotations = 0;
  function close(id: string) {
    leases.delete(id);
    for (const [connector, hold] of holds)
      if (hold.leaseId === id) holds.delete(connector);
    // As the hosted desk does, the next try asks with a new attempt id.
    desk.identity.attemptId = "attempt-" + ++rotations;
  }
  function sending(id: string) {
    return [...sends.values()].some(
      (row) => row.leaseId === id && row.state === "sending",
    );
  }
  function sweep() {
    for (const [id, lease] of leases) {
      if (lease.expiresAt > now()) continue;
      if (!sending(id)) close(id);
      else
        for (const hold of holds.values())
          if (hold.leaseId === id) hold.status = "held";
    }
  }
  const desk: FrontDesk = {
    identity: {
      organizationId: "fixture",
      actorUserId: "fixture-user",
      attemptId: "first",
    },
    calls: gate,
    async request(input) {
      const prior = attempts.get(input.attemptId);
      if (prior) {
        if (prior.request !== JSON.stringify(input))
          return { outcome: "unsupported", reason: "requirement_unavailable" };
        const lease = leases.get(prior.leaseId);
        if (lease && lease.expiresAt > now())
          return { outcome: "granted", lease };
        const status = sending(prior.leaseId) ? "held" : "closed";
        return { outcome: "ended", leaseId: prior.leaseId, status };
      }
      const requested = input.servers.map((server) => ({
        ...server,
        connectorId: "conn-" + server.serverId,
      }));
      const openedAt = now();
      if (input.deadlineAt <= openedAt)
        return { outcome: "unsupported", reason: "deadline_passed" };
      if (requested.some((h) => holds.has(h.connectorId)))
        return { outcome: "wait", reason: "connector_busy" };
      const leaseId = "lease-" + ++next;
      attempts.set(input.attemptId, { leaseId, request: JSON.stringify(input) });
      deadlines.set(leaseId, input.deadlineAt);
      const lease = {
        leaseId,
        webAccountId: input.webAccountId,
        generation: 1,
        expiresAt: expiry(leaseId, openedAt),
        holds: requested,
      };
      leases.set(leaseId, lease);
      for (const h of requested)
        holds.set(h.connectorId, {
          ...h,
          leaseId,
          openedAt,
          runId: input.runId,
          turnId: input.turnId,
          status: "active",
        });
      return { outcome: "granted", lease };
    },
    async renew(id) {
      const lease = leases.get(id);
      const at = now();
      if (!lease || lease.expiresAt <= at) throw new Error("Expired");
      lease.expiresAt = expiry(id, at);
      return { expiresAt: lease.expiresAt };
    },
    async release(id) {
      if (!leases.has(id)) return "released";
      if (sending(id)) return "sending";
      for (const hold of holds.values()) {
        if (
          hold.leaseId === id &&
          ledger
            .forTurn(hold.turnId)
            .some(
              (r) => rows.get(r.id)?.leaseId === id && r.state === "forwarded",
            )
        )
          return "forwarded";
      }
      close(id);
      return "released";
    },
    journal: {
      async read({ leaseId, sendKey }) {
        return sends.get(key(leaseId, sendKey));
      },
      async claim(row) {
        const k = key(row.leaseId, row.sendKey);
        if (sends.has(k) || !leases.has(row.leaseId)) return false;
        sends.set(k, row);
        return true;
      },
      async settle({ leaseId, sendKey }, change) {
        const row = sends.get(key(leaseId, sendKey));
        if (!row || row.state === "not_sent")
          throw new Error("No pending send");
        if (row.state !== "sending") return;
        Object.assign(row, change, { settledAt: now() });
        // As on the backend, a send settled not_sent ends its lease.
        if (change.state === "not_sent") close(leaseId);
      },
    },
  };
  return { desk, clock, sweep, holds, gate, rows, sends };
}
