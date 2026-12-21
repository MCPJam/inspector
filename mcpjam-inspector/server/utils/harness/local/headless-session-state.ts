/**
 * The harness session state of a headless run (`headless.ts`), kept in this
 * process instead of the backend's `/web/harness/session-state/*`.
 *
 * A lane is one owner's conversation with one harness: for an eval, one
 * iteration's attempt on one model. A turn claims the lane, runs, commits
 * what the next turn resumes from, and releases it. Answered here with the
 * backend's own rules for what a headless run reaches: a stale version or a
 * lease another turn holds is refused, a changed runtime starts the lane
 * fresh, and anything else (snapshots, which need a cloud box) is
 * unavailable.
 */

type Lane = {
  version: number;
  state: unknown;
  fingerprint?: string;
  lease?: { id: string; until: number };
};

type Answer =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; status: number; error: string };

function laneKey(body: Record<string, unknown>): string {
  return JSON.stringify([
    body.projectId,
    body.harnessId,
    body.ownerType,
    body.chatSessionId ?? body.evalIterationId,
    body.evalExecutionAttemptId ?? null,
    body.modelId ?? null,
    body.journeyRunId ?? null,
    body.hostId ?? null,
  ]);
}

export function createHeadlessSessionState(now: () => number = Date.now) {
  const lanes = new Map<string, Lane>();
  const laneOf = (body: Record<string, unknown>): Lane => {
    const key = laneKey(body);
    let lane = lanes.get(key);
    if (!lane) {
      lane = { version: 0, state: null };
      lanes.set(key, lane);
    }
    return lane;
  };
  const holds = (lane: Lane, leaseId: unknown) =>
    lane.lease !== undefined && lane.lease.id === leaseId;

  return {
    /** One `session-state/<path>` request, answered as the backend would. */
    post(path: string, body: Record<string, unknown>): Answer {
      const lane = laneOf(body);
      switch (path) {
        case "claim": {
          if (lane.lease && lane.lease.until > now() && lane.lease.id !== body.leaseId) {
            return { ok: false, status: 409, error: "harness_turn_in_progress" };
          }
          lane.lease = {
            id: String(body.leaseId),
            until: now() + Number(body.leaseTtlMs ?? 0),
          };
          const changed =
            lane.state !== null &&
            lane.fingerprint !== undefined &&
            lane.fingerprint !== body.runtimeFingerprint;
          return {
            ok: true,
            payload: {
              ok: true,
              state: changed ? null : lane.state,
              stateVersion: lane.version,
              fingerprintChanged: changed,
            },
          };
        }
        case "heartbeat": {
          const extended = holds(lane, body.leaseId);
          if (extended) lane.lease!.until = now() + Number(body.leaseTtlMs ?? 0);
          return { ok: true, payload: { ok: true, extended } };
        }
        case "commit": {
          if (!holds(lane, body.leaseId) || body.expectedStateVersion !== lane.version) {
            return { ok: false, status: 409, error: "harness_session_state_conflict" };
          }
          lane.state = {
            harnessSessionId: body.harnessSessionId,
            resumeState: body.resumeState,
            computerId: body.computerId,
            ...(body.awaitingApproval === true ? { awaitingApproval: true } : {}),
          };
          lane.fingerprint =
            typeof body.runtimeFingerprint === "string" ? body.runtimeFingerprint : undefined;
          lane.version += 1;
          lane.lease = undefined;
          return { ok: true, payload: { ok: true, stateVersion: lane.version } };
        }
        case "release":
          if (holds(lane, body.leaseId)) lane.lease = undefined;
          return { ok: true, payload: { ok: true } };
        case "unknown-result":
          return { ok: true, payload: { ok: true } };
        case "settle-stopped":
          if (holds(lane, body.leaseId)) lane.lease = undefined;
          return { ok: true, payload: { ok: true, settled: true } };
        case "bind-turn": {
          const servers = Array.isArray(body.servers) ? body.servers : [];
          const handles: Record<string, string> = {};
          for (const server of servers as Array<{ serverId?: unknown }>) {
            if (typeof server.serverId === "string") {
              handles[server.serverId] = `local:${server.serverId}`;
            }
          }
          return { ok: true, payload: { ok: true, bound: true, handles } };
        }
        default:
          return {
            ok: false,
            status: 501,
            error: `session-state/${path} is not available in a local run`,
          };
      }
    },
  };
}
