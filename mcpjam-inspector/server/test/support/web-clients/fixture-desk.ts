import { ConvexError } from "convex/values";
import type { WebClientService } from "../../../services/web-clients/backend-connector-resolver.js";
import type {
  FrontDesk,
  Lease,
  Refusal,
  SendRow,
} from "../../../services/web-clients/front-desk.js";
import { fixtureHolds } from "./fixture-holds.js";
import { FixtureClock } from "./scripted-client.js";

/** How long a fixture lease lives past its grant or last renewal. */
export const FIXTURE_LEASE_TTL_MS = 1000;
/** The front desk's limits on a call's arguments: inline, then as an upload. */
const INLINE_BYTES = 192 * 1024;
const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
const UPLOAD_URL = "https://storage.fixture.invalid/upload/";

/** A call as `recordBatch` takes it. */
type BatchCall = {
  jsonrpcId: string;
  toolName: string;
  toolUseId?: string;
  argsHash: string;
  argsJson?: string;
  argsBlob?: { storageId: string; bytes: number };
  refusal?: Refusal;
  denial?: object;
};
/** A ledger row as the front desk keeps it: arguments inline or uploaded. */
type ServedRow = Omit<BatchCall, "argsJson" | "argsBlob"> & {
  id: string;
  connectorId: string;
  leaseId?: string;
  runId?: string;
  turnId?: string;
  held?: boolean;
  args?: { json: string } | { blobId: string; bytes: number };
  state: "forwarded" | "result" | "error" | "lost" | "refused";
  forwardedAt: number;
  settledAt?: number;
};

function invalid(): never {
  throw new ConvexError({ code: "INVALID_WEB_CLIENT_REQUEST" });
}

/**
 * A front desk in memory, on its own clock unless `realTime`: a test that
 * drives a real page keeps the desk's time with the turn's.
 */
export function fixtureDesk(options: { realTime?: boolean } = {}) {
  const { gate, holds, ledger, rows, refused } = fixtureHolds();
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
  // Who each lease was granted to, and when: the service reads check both.
  const granted = new Map<
    string,
    { at: number; projectId: string; actorUserId: string; turnId: string }
  >();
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
      const { projectId, actorUserId, turnId } = input;
      granted.set(leaseId, { at: openedAt, projectId, actorUserId, turnId });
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
      // A call recorded through the service and still unanswered.
      for (const row of served.values())
        if (row.leaseId === id && row.state === "forwarded") return "forwarded";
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
  /**
   * The hold a connector's calls are recorded under, as the front desk
   * decides it: a live lease's, or a held one's while its send is unsettled.
   */
  function sharedHold(connectorId: string) {
    const hold = holds.get(connectorId);
    if (!hold) return undefined;
    const lease = leases.get(hold.leaseId);
    const held = !lease || lease.expiresAt <= now() || hold.status === "held";
    return held && !sending(hold.leaseId) ? undefined : hold;
  }
  const uploads = new Map<string, { text: string; type: string; at: number }>();
  const served = new Map<string, ServedRow>();
  let issued = 0;
  /** The arguments a call's row keeps, by the front desk's rules for each form. */
  function storedArgs(call: BatchCall, keep: boolean, grantedAt?: number) {
    if (call.argsJson !== undefined) {
      const fits = Buffer.byteLength(call.argsJson) <= INLINE_BYTES;
      return { fits, args: keep && fits ? { json: call.argsJson } : undefined };
    }
    if (!call.argsBlob) return { fits: true };
    const { storageId, bytes } = call.argsBlob;
    const blob = uploads.get(storageId);
    // Storage made before the lease's grant was not made for this call.
    if (!blob || grantedAt === undefined || blob.at < grantedAt)
      return { fits: false };
    const fits =
      Buffer.byteLength(blob.text) === bytes &&
      bytes > INLINE_BYTES &&
      bytes <= UPLOAD_MAX_BYTES;
    if (keep && fits) return { fits, args: { blobId: storageId, bytes } };
    uploads.delete(storageId);
    return { fits };
  }
  function entry(row: ServedRow) {
    const { args, leaseId, held, forwardedAt, settledAt, ...rest } = row;
    return {
      ...rest,
      ...(leaseId ? { leaseId, held } : {}),
      ...(args && "json" in args ? { argsJson: args.json } : {}),
      ...(args && "blobId" in args
        ? { argsBytes: args.bytes, argsInBlob: true }
        : {}),
      forwardedAt: new Date(forwardedAt).toISOString(),
      ...(settledAt === undefined
        ? {}
        : { settledAt: new Date(settledAt).toISOString() }),
    };
  }
  function recordBatch(command: Record<string, unknown>) {
    const { connectorId, leaseId } = command;
    const calls = command.calls as BatchCall[];
    if (typeof connectorId !== "string" || !calls.length || calls.length > 100)
      invalid();
    for (const call of calls) {
      const forms =
        Number(call.argsJson !== undefined) + Number(!!call.argsBlob);
      if (
        !/^[a-f0-9]{64}$/.test(call.argsHash) ||
        !call.toolName ||
        !call.jsonrpcId ||
        forms > 1 ||
        (forms === 0 && call.refusal !== "no_hold") ||
        "args" in call
      )
        invalid();
      if (call.argsJson !== undefined) {
        try {
          JSON.parse(call.argsJson);
        } catch {
          invalid();
        }
      }
    }
    const hold = sharedHold(connectorId);
    const current = hold && hold.leaseId === leaseId ? hold : undefined;
    const grantedAt =
      typeof leaseId === "string" ? granted.get(leaseId)?.at : undefined;
    return calls.map((call) => {
      const { argsJson: _, argsBlob: __, refusal: decision, ...rest } = call;
      const { fits, args } = storedArgs(call, !!current, grantedAt);
      const refusal = !current
        ? "no_hold"
        : (decision ?? (fits ? undefined : "not_recorded"));
      const row: ServedRow = {
        ...rest,
        id: "row-" + (served.size + 1),
        connectorId,
        ...(current
          ? {
              leaseId: current.leaseId,
              runId: current.runId,
              turnId: current.turnId,
              held: current.status === "held",
            }
          : {}),
        ...(args ? { args } : {}),
        state: refusal ? "refused" : "forwarded",
        ...(refusal ? { refusal, settledAt: now() } : {}),
        forwardedAt: now(),
      };
      served.set(row.id, row);
      return entry(row);
    });
  }
  function turnCallPage(command: Record<string, unknown>) {
    const scope = command.scope as {
      projectId: string;
      leaseId: string;
      generation: number;
      turnId: string;
    };
    const owner = granted.get(scope.leaseId);
    if (
      owner?.projectId !== scope.projectId ||
      owner.actorUserId !== command.actorUserId ||
      owner.turnId !== scope.turnId ||
      scope.generation !== 1
    )
      throw new ConvexError({ code: "INVALID_EVIDENCE_LEASE" });
    const ofTurn = [...served.values()].filter(
      (row) => row.turnId === scope.turnId,
    );
    const start = Number(command.cursor ?? 0);
    const page = ofTurn.slice(start, start + 6);
    return {
      entries: page.filter((row) => row.leaseId === scope.leaseId).map(entry),
      cursor: start + 6 < ofTurn.length ? String(start + 6) : null,
    };
  }
  /**
   * The front desk's service commands for a turn's calls, with the
   * backend's rules: arguments inline up to 192 KiB, an upload made for the
   * lease above it, up to 8 MiB, none only when refused no_hold.
   */
  const service: WebClientService = {
    async read(command) {
      if (command.action === "turnCallPage") return turnCallPage(command);
      return invalid();
    },
    async apply(command) {
      switch (command.action) {
        case "argsUploadUrl": {
          const hold = sharedHold(String(command.connectorId));
          if (hold?.leaseId !== command.leaseId)
            return { ok: false, reason: "no_hold" };
          return {
            ok: true,
            uploadUrl: UPLOAD_URL + ++issued,
            contentType: "application/json; lease=" + hold.leaseId,
          };
        }
        case "recordBatch":
          return recordBatch(command);
        case "settleWebToolCall": {
          const row = served.get(String(command.id));
          if (row?.state === "forwarded")
            Object.assign(row, { state: command.state, settledAt: now() });
          return { settled: true };
        }
        default:
          return invalid();
      }
    },
  };
  /** Convex storage's upload endpoint: a POST stores its body. */
  const upload: typeof fetch = async (url, init) => {
    const target = String(url);
    if (!target.startsWith(UPLOAD_URL) || init?.method !== "POST")
      return new Response(null, { status: 404 });
    const storageId = "storage-" + target.slice(UPLOAD_URL.length);
    const type = new Headers(init.headers).get("content-type") ?? "";
    uploads.set(storageId, { text: String(init.body), type, at: now() });
    return Response.json({ storageId });
  };
  return {
    desk,
    clock,
    sweep,
    holds,
    gate,
    rows,
    refused,
    sends,
    service,
    upload,
    uploads,
    served,
  };
}
