/**
 * Inspector → Convex client for harness multi-turn continuity (the generic
 * `harnessSessions` lane). Same bearer-authed fetch shape as
 * `harness-proxy-token-client.ts` / `harness-model-broker.ts`.
 *
 * The lane is keyed server-side by (projectId, harnessId, ownerType, ownerKey);
 * the inspector supplies the owner-identifying fields and the signed-in userId
 * is injected server-side from the bearer. Backed by
 * `convex/http.ts:/web/harness/session-state/{claim,heartbeat,release,commit}`.
 */
import { type Harness } from "@mcpjam/sdk/host-config/internal";
import type { ExecutionScope } from "../execution-scope.js";
import { logger } from "../logger.js";
import { headlessLocalHarness } from "./local/headless.js";
import type { HarnessResetReason } from "@/shared/harness-session";
import {
  readHarnessEvidenceDecision,
  type HarnessEvidenceDecision,
} from "./harness-proxy-token-client.js";

export type HarnessOwnerType =
  | "direct-chat"
  | "scenario-chat"
  | "eval-case"
  // Journey-runner multi-turn continuity (swarm). Keyed on the journey run +
  // pinned host + chatSessionId server-side (see backend `resolveHarnessOwner
  // Scope`), so a swarm harness session never collides with a Direct/Scenario
  // lane. Distinct from the reserved guest-execution `swarm-worker` owner.
  | "swarm-chat"
  | "swarm-worker";

/** Owner-identifying fields sent on every session-state call. Spread into the
 *  claim/heartbeat/release/commit bodies, so `harnessId` (a lane-key dimension)
 *  reaches all four — this is what keeps a Codex turn from resuming a Claude Code
 *  lane (the backend keys by projectId, harnessId, ownerType, ownerKey). */
export type HarnessOwnerRef = {
  projectId: string;
  /** The harness running this turn — part of the lane key. */
  harnessId: Harness;
  ownerType: HarnessOwnerType;
  chatSessionId?: string;
  evalIterationId?: string;
  evalExecutionAttemptId?: string;
  evalRunId?: string;
  evalHostConfigId?: string;
  evalSandboxRowId?: string;
  evalSandboxId?: string;
  evalLocalMachineId?: string;
  evalLocalWorkspaceGrantId?: string;
  evalLocalRuntimeId?: string;
  modelId?: string;
  scenarioId?: string;
  /** Swarm (`swarm-chat`) owner key dimensions: the journey run + pinned host.
   *  REQUIRED alongside `chatSessionId` when `ownerType === "swarm-chat"` — the
   *  backend `resolveHarnessOwnerScope` throws without them. Spread into every
   *  session-state body so claim/heartbeat/release re-resolve the same lane. */
  journeyRunId?: string;
  hostId?: string;
  /** Phase 3 scope. When present, the backend resolves the owner lane via
   *  resolveExecutionAccess (guest / swarm grant) instead of the member-only
   *  project-role gate. Spread into every session-state body (claim / heartbeat
   *  / release / commit) so all four re-resolve identically. */
  executionScope?: ExecutionScope;
};

export type HarnessResumePayload = {
  harnessSessionId: string;
  resumeState: unknown;
  computerId: string;
  /** WS3: when true, `resumeState` is a `continue-turn` payload (the turn paused
   *  for a tool approval) — resume with `createSession({ continueFrom })` +
   *  `continueStream`, not `resumeFrom` + `stream`. */
  awaitingApproval?: boolean;
};

type HarnessSessionCommitBase = {
  leaseId: string;
  expectedStateVersion: number;
  harnessId: Harness;
  harnessSessionId: string;
  resumeState: unknown;
  computerId: string;
  runtimeFingerprint: string;
  skillsHash?: string;
  executionScope?: ExecutionScope;
  awaitingApproval?: boolean;
};

/** Resume-state commit applied atomically with a chat transcript. */
export type HarnessSessionCommitPayload = HarnessSessionCommitBase & {
  // `swarm-chat` = journey-runner continuity. The backend derives the lane's
  // journeyRunId/hostId from the ingest payload's top-level swarm attribution,
  // so they are NOT carried on the commit object itself.
      ownerType: "direct-chat" | "scenario-chat" | "swarm-chat";
      chatSessionId: string;
      scenarioId?: string;
};

/** Eval commits use the caller-owned session endpoint rather than chat ingestion. */
export type EvalHarnessSessionCommitPayload = HarnessSessionCommitBase & {
      ownerType: "eval-case";
      projectId: string;
      evalIterationId: string;
      evalExecutionAttemptId: string;
      evalRunId?: string;
      evalHostConfigId: string;
      evalSandboxRowId?: string;
      evalSandboxId?: string;
      evalLocalMachineId?: string;
      evalLocalWorkspaceGrantId?: string;
      evalLocalRuntimeId?: string;
      modelId: string;
};

export type HarnessCallerSessionCommitPayload =
  | HarnessSessionCommitPayload
  | EvalHarnessSessionCommitPayload;

export function assertChatHarnessSessionCommit(
  commit: HarnessCallerSessionCommitPayload | undefined,
): HarnessSessionCommitPayload | undefined {
  if (commit?.ownerType === "eval-case") {
    throw new Error("An Eval harness checkpoint cannot be persisted as a chat session.");
  }
  return commit;
}

export type HarnessClaimResult =
  | {
      ok: true;
      state: HarnessResumePayload | null;
      stateVersion: number;
      fingerprintChanged: boolean;
      supportsApprovalFence?: true;
      supportsScopeStepUpHandoff?: true;
      scopeStepUpHandoff?: { toolCallId: string };
      laneId?: string;
    }
  | { ok: false; status: number; error: string };

export type HarnessResumeEligibility = {
  resume: boolean;
  reason?: HarnessResetReason;
};

/**
 * Decide whether a claimed harness session sidecar can warm-resume on THIS
 * computer/sandbox, and if not, why. Pure + side-effect-free so the resume
 * policy is unit-testable without a live harness runner.
 *
 *  - no prior state                      → fresh, no reason (normal first turn).
 *  - computerId moved                    → `sandbox-replaced` (control-plane reprovision).
 *  - prior bridge sandboxId ≠ current    → `sandbox-replaced` (box swapped under the same computer).
 *  - prior sidecar has no bridge sandbox → `legacy-cold-resume` (pre-`detach()` state; still
 *                                          attempt the disk/cold resume, but don't claim warm continuity).
 *  - otherwise                           → resume.
 *
 * The bridge sandbox id is read defensively from the opaque `resumeState`
 * (`detach()` embeds it at `data.bridge.sandboxId`); an unexpected shape
 * degrades to the legacy path rather than throwing. This only detects a
 * REPROVISIONED box — it cannot tell whether a bridge died inside the SAME
 * sandbox, and does not need to: a resumed turn respawns its bridge rather
 * than reattaching (`diskResumeState`).
 */
export function getHarnessResumeEligibility(args: {
  state: HarnessResumePayload | null | undefined;
  computerId: string;
  sandboxId: string;
}): HarnessResumeEligibility {
  const { state, computerId, sandboxId } = args;
  if (!state) return { resume: false };
  if (state.computerId !== computerId) {
    return { resume: false, reason: "sandbox-replaced" };
  }
  const priorSandboxId = (
    state.resumeState as
      | { data?: { bridge?: { sandboxId?: unknown } } }
      | null
      | undefined
  )?.data?.bridge?.sandboxId;
  if (typeof priorSandboxId === "string" && priorSandboxId.length > 0) {
    return priorSandboxId === sandboxId
      ? { resume: true }
      : { resume: false, reason: "sandbox-replaced" };
  }
  return { resume: true, reason: "legacy-cold-resume" };
}

export function getConvexHttpUrl(): string {
  const convexHttpUrl = process.env.CONVEX_HTTP_URL;
  if (!convexHttpUrl) {
    throw new Error("CONVEX_HTTP_URL is required for harness session-state");
  }
  return convexHttpUrl;
}

export async function postSessionState(
  pathSuffix: string,
  bearer: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<
  { ok: true; payload: any } | { ok: false; status: number; error: string }
> {
  // A headless run (`mcpjam test`) keeps its lanes in its own process.
  const headless = headlessLocalHarness();
  if (headless) return headless.sessions.post(pathSuffix, body);
  const url = new URL(
    `/web/harness/session-state/${pathSuffix}`,
    getConvexHttpUrl()
  ).toString();
  const authorization = bearer.startsWith("Bearer ")
    ? bearer
    : `Bearer ${bearer}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    logger.error(`[harness-session-state] ${pathSuffix} network error`, err);
    return {
      ok: false,
      status: 502,
      error: "Failed to reach session-state endpoint",
    };
  }
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.ok ? 502 : response.status,
      error: `session-state/${pathSuffix} returned ${response.status} with non-JSON body`,
    };
  }
  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      status: response.ok ? 502 : response.status,
      error:
        typeof payload?.error === "string"
          ? payload.error
          : `session-state/${pathSuffix} failed (${response.status})`,
    };
  }
  return { ok: true, payload };
}

export function sessionClaimConflictMessage(reason: string | undefined): string {
  switch (reason) {
    case "harness_turn_cancelled":
      return "This turn was stopped. Send a new message to continue.";
    case "harness_approval_expired":
      return "This approval has ended. Send a new message to request the action again.";
    case "harness_approval_pending":
      return "Answer the pending tool approval before sending another message, or start a new chat.";
    case "harness_turn_in_progress":
      return "This turn is still running. Wait for it to finish before sending another message.";
    case "harness_scope_step_up_pending":
      return "Finish or cancel the server authorization before sending another message. If authorization has expired, start a new chat.";
    case "harness_turn_result_unknown":
      return "Couldn't confirm whether the previous turn's action completed. Start a new chat before trying it again.";
    default:
      return "Couldn't continue this chat. Try again or start a new chat.";
  }
}

export async function claimHarnessSessionState(args: {
  apiInputResume?: { turnId: string; executionOwnerToken: string };
  approvalIds?: string[];
  requestId?: string;
  /** The call each decision names, so a renumbered approval id cannot take the lease. */
  approvalCalls?: Array<{ approvalId: string; toolCallId: string }>;
  apiResume?: {turnId: string; executionOwnerToken: string; decisions: Array<{approvalId: string; toolCallId: string; approved: boolean}>};
  owner: HarnessOwnerRef;
  runtimeFingerprint: string;
  /** Project-skills fingerprint; OMIT on a transient skills-fetch failure so the
   *  backend reuses the stored hash (no resume churn). "" means an empty project. */
  skillsHash?: string;
  leaseId: string;
  localStoppedProofHash?: string;
  leasedBy: string;
  leaseTtlMs: number;
  bearer: string;
  signal?: AbortSignal;
}): Promise<HarnessClaimResult> {
  const res = await postSessionState(
    "claim",
    args.bearer,
    {
      ...args.owner,
      ...(args.approvalIds !== undefined ? { approvalIds: args.approvalIds } : {}),
      ...(args.apiResume ? {apiResume: args.apiResume} : {}),
      ...(args.apiInputResume ? { apiInputResume: args.apiInputResume } : {}),
      ...(args.approvalCalls !== undefined ? { approvalCalls: args.approvalCalls } : {}),
      runtimeFingerprint: args.runtimeFingerprint,
      ...(args.skillsHash !== undefined ? { skillsHash: args.skillsHash } : {}),
      leaseId: args.leaseId,
      ...(args.localStoppedProofHash ? { localStoppedProofHash: args.localStoppedProofHash } : {}),
      leasedBy: args.leasedBy,
      leaseTtlMs: args.leaseTtlMs,
      ...(args.requestId ? { requestId: args.requestId } : {}),
    },
    args.signal
  );
  if (!res.ok) return res;
  return {
    ok: true,
    state: res.payload.state ?? null,
    stateVersion: Number(res.payload.stateVersion ?? 0),
    fingerprintChanged: Boolean(res.payload.fingerprintChanged),
    ...(res.payload.supportsScopeStepUpHandoff === true ? { supportsScopeStepUpHandoff: true } : {}),
    ...(res.payload.supportsScopeStepUpHandoff === true && res.payload.state === null && typeof res.payload.scopeStepUpHandoff?.toolCallId === "string"
      ? { scopeStepUpHandoff: { toolCallId: res.payload.scopeStepUpHandoff.toolCallId } } : {}),
    ...(res.payload.supportsApprovalFence === true ? { supportsApprovalFence: true } : {}),
    ...(typeof res.payload.laneId === "string" ? { laneId: res.payload.laneId } : {}),
  };
}

/**
 * Heartbeat outcome (never throws):
 *  - `ok`        — lease extended.
 *  - `lost`      — backend DEFINITIVELY says the lease is gone or owned by
 *                  another turn (200 with ok:false, or a 4xx). The caller must
 *                  abort: continuing would mutate a stolen session.
 *  - `retryable` — transient (network, timeout, 5xx, malformed body). The caller
 *                  should log and retry on the next tick, NOT abort on a blip.
 */
export type HarnessHeartbeatResult = "ok" | "lost" | "retryable";

export async function heartbeatHarnessSessionState(args: {
  owner: HarnessOwnerRef;
  leaseId: string;
  leaseTtlMs: number;
  bearer: string;
  signal?: AbortSignal;
}): Promise<HarnessHeartbeatResult> {
  const res = await postSessionState("heartbeat", args.bearer, {
    ...args.owner,
    leaseId: args.leaseId,
    leaseTtlMs: args.leaseTtlMs,
  }, args.signal);
  if (res.ok) {
    // The request reached the endpoint; `extended` is the definitive answer.
    return res.payload?.extended === true ? "ok" : "lost";
  }
  // postSessionState maps network failures + malformed bodies to status 502.
  if (res.status >= 500) return "retryable";
  return "lost"; // definitive 4xx (e.g. membership/lease rejection)
}

/** Pin the observed uncertain outcome to this claim even when the browser
 * disconnected before its cancellation mutation reached Convex. */
export async function markHarnessTurnResultUnknown(args: {
  owner: HarnessOwnerRef;
  leaseId: string;
  requestId: string;
  bearer: string;
  signal: AbortSignal;
}): Promise<void> {
  const result = await postSessionState(
    "unknown-result",
    args.bearer,
    { ...args.owner, leaseId: args.leaseId, requestId: args.requestId },
    args.signal,
  );
  if (!result.ok) throw new Error(result.error);
}

export async function releaseHarnessSessionState(args: {
  owner: HarnessOwnerRef;
  leaseId: string;
  bearer: string;
  /** Deadline. Release runs on the TERMINAL path, where an unbounded await
   *  holds the whole turn open — see the teardown note in `run-harness-turn`. */
  signal?: AbortSignal;
}): Promise<void> {
  const res = await postSessionState(
    "release",
    args.bearer,
    {
      ...args.owner,
      leaseId: args.leaseId,
    },
    args.signal
  );
  if (!res.ok) {
    logger.warn("[harness-session-state] release failed", { error: res.error });
  }
}

export async function settleStoppedHarnessLease(args: {
  owner: HarnessOwnerRef;
  leaseId: string;
  requestId: string;
  sessionDocId: string;
  proof: string;
  bearer: string;
  signal: AbortSignal;
}): Promise<boolean> {
  const result = await postSessionState(
    "settle-stopped",
    args.bearer,
    {
      ...args.owner, leaseId: args.leaseId, requestId: args.requestId,
      sessionDocId: args.sessionDocId, proof: args.proof,
    },
    args.signal,
  );
  if (result.ok && result.payload.settled === true) return true;
  logger.warn("[harness-session-state] stopped lease settlement unacknowledged", {
    status: result.ok ? 502 : result.status,
  });
  return false;
}

/** One server a session-handle turn binds, with the policy digest its envelope carries. */
export type HarnessSessionTurnServer = {
  serverId: string;
  connectionId?: string;
  policyDigest: string;
};

/**
 * Bind this turn to the lane's lease and get the lane's session handles
 * (`/web/harness/session-state/bind-turn`). The backend returns the same handle
 * for a server on every turn of the lane, so a runtime that fingerprints its
 * MCP configuration sees no change; the binding itself ends with the lease.
 */
export async function bindHarnessSessionTurn(args: {
  owner: HarnessOwnerRef;
  leaseId: string;
  turnId: string;
  servers: HarnessSessionTurnServer[];
  bearer: string;
  signal?: AbortSignal;
}): Promise<
  | {
      ok: true;
      handles: Record<string, string>;
      harnessEvidence?: HarnessEvidenceDecision;
    }
  | { ok: false; status: number; error: string }
> {
  const res = await postSessionState(
    "bind-turn",
    args.bearer,
    {
      ...args.owner,
      leaseId: args.leaseId,
      turnId: args.turnId,
      servers: args.servers,
    },
    args.signal
  );
  if (!res.ok) return res;
  if (res.payload?.bound !== true)
    return {
      ok: false,
      status: 409,
      error: `The turn could not be bound to its session (${String(res.payload?.reason ?? "unknown")}).`,
    };
  const returned: unknown = res.payload.handles;
  const handles: Record<string, string> = {};
  for (const { serverId } of args.servers) {
    const handle =
      returned && typeof returned === "object"
        ? Reflect.get(returned, serverId)
        : undefined;
    if (typeof handle !== "string" || !handle)
      return {
        ok: false,
        status: 502,
        error: "The session binding returned no handle for a selected server.",
      };
    handles[serverId] = handle;
  }
  const harnessEvidence = args.owner.ownerType === "eval-case"
    ? readHarnessEvidenceDecision(res.payload?.harnessEvidence)
    : undefined;
  if (
    args.owner.ownerType === "eval-case" &&
    args.owner.evalRunId &&
    !harnessEvidence
  )
    return {
      ok: false,
      status: 502,
      error: "The session binding returned no frozen Eval evidence decision.",
    };
  return {
    ok: true,
    handles,
    ...(harnessEvidence ? { harnessEvidence } : {}),
  };
}

/** Bounded: the caller awaits this on its terminal path. */
const UNCOMMITTED_LANE_RELEASE_TIMEOUT_MS = 5_000;

/**
 * Release the lane a caller-persist turn's commit was minted against, without
 * applying the commit.
 *
 * For a turn whose transcript did not land: its resume state must not advance
 * past the saved conversation, and keeping the lease would refuse the next
 * turn until its TTL. The backend checks the lease id, so a lane that was
 * committed or claimed again since is left alone. A failed release is logged
 * by `releaseHarnessSessionState`; the lease TTL then recovers the lane.
 */
export async function releaseUncommittedHarnessLane(args: {
  commit: HarnessSessionCommitPayload;
  projectId: string;
  bearer: string;
  /** A `swarm-chat` lane's key; the commit itself does not carry them. */
  journeyRunId?: string;
  hostId?: string;
}): Promise<void> {
  const { commit } = args;
  await releaseHarnessSessionState({
    owner: {
      projectId: args.projectId,
      harnessId: commit.harnessId,
      ownerType: commit.ownerType,
      chatSessionId: commit.chatSessionId,
      ...(commit.scenarioId ? { scenarioId: commit.scenarioId } : {}),
      ...(args.journeyRunId ? { journeyRunId: args.journeyRunId } : {}),
      ...(args.hostId ? { hostId: args.hostId } : {}),
      ...(commit.executionScope
        ? { executionScope: commit.executionScope }
        : {}),
    },
    leaseId: commit.leaseId,
    bearer: args.bearer,
    signal: AbortSignal.timeout(UNCOMMITTED_LANE_RELEASE_TIMEOUT_MS),
  });
}

export async function markUncommittedHarnessLaneUnknown(args: {
  commit: HarnessSessionCommitPayload;
  projectId: string;
  requestId: string;
  bearer: string;
  journeyRunId?: string;
  hostId?: string;
}): Promise<void> {
  const { commit } = args;
  const res = await postSessionState(
    "unknown-result",
    args.bearer,
    {
      projectId: args.projectId,
      ownerType: commit.ownerType,
      chatSessionId: commit.chatSessionId,
      harnessId: commit.harnessId,
      leaseId: commit.leaseId,
      requestId: args.requestId,
      ...(commit.scenarioId ? { scenarioId: commit.scenarioId } : {}),
      ...(args.journeyRunId ? { journeyRunId: args.journeyRunId } : {}),
      ...(args.hostId ? { hostId: args.hostId } : {}),
      ...(commit.executionScope ? { executionScope: commit.executionScope } : {}),
    },
    AbortSignal.timeout(UNCOMMITTED_LANE_RELEASE_TIMEOUT_MS),
  );
  if (!res.ok) {
    logger.warn("[harness-session-state] marking result unknown failed", {
      error: res.error,
    });
  }
}

/** The backend may have committed the pause before losing the response. */
export class ApiFormCommitUnconfirmedError extends Error {
  static readonly code = "FORM_CHECKPOINT_UNCONFIRMED";

  constructor() {
    super("Couldn't confirm that the form was saved. Check whether the tool ran before starting another turn.");
  }
}

export async function commitHarnessSessionState(args: {
  apiInputPause?: import("./api-turn-mrtr-suspension.js").ApiTurnInputPause;
  guardedApprovalIds?: string[];
  apiPause?: {turnId: string; executionOwnerToken: string; hostConfigId: string; resumeRequestJson: string};
  owner: HarnessOwnerRef;
  leaseId: string;
  expectedStateVersion: number;
  harnessSessionId: string;
  resumeState: unknown;
  computerId: string;
  runtimeFingerprint: string;
  /** Omit on a failed/skipped skills fetch so the stored hash is preserved. */
  skillsHash?: string;
  awaitingApproval?: boolean;
  bearer: string;
  /** Deadline — same terminal-path reasoning as `releaseHarnessSessionState`. */
  signal?: AbortSignal;
}): Promise<boolean> {
  const body = {
    ...args.owner,
    leaseId: args.leaseId,
    expectedStateVersion: args.expectedStateVersion,
    harnessSessionId: args.harnessSessionId,
    resumeState: args.resumeState,
    computerId: args.computerId,
    runtimeFingerprint: args.runtimeFingerprint,
    ...(args.skillsHash !== undefined ? { skillsHash: args.skillsHash } : {}),
    ...(args.awaitingApproval ? { awaitingApproval: true } : {}),
    ...(args.apiPause ? {apiPause: args.apiPause} : {}),
    ...(args.apiInputPause ? { apiInputPause: args.apiInputPause } : {}),
    ...(args.guardedApprovalIds ? { guardedApprovalIds: args.guardedApprovalIds } : {}),
  };
  // Match the backend's full commit-request limit, including the ownership envelope.
  if (Buffer.byteLength(JSON.stringify(body)) > 768 * 1024)
    throw new Error(
      "The agent could not save this approval because its conversation state is too large. Start a new chat.",
    );
  const formAttemptSignal = args.apiInputPause
    ? AbortSignal.any([AbortSignal.timeout(5_000), ...(args.signal ? [args.signal] : [])])
    : args.signal;
  const res = await postSessionState("commit", args.bearer, body, formAttemptSignal);
  if (!res.ok) {
    if (args.apiInputPause && res.status >= 500) {
      logger.warn("[harness-session-state] form commit unconfirmed", { status: res.status });
      // This only retries the backend checkpoint. The same lease and state
      // version can apply once, and no native or MCP call is sent again.
      if (!args.signal?.aborted) {
        const retry = await postSessionState(
          "commit", args.bearer, body, args.signal ?? AbortSignal.timeout(10_000),
        );
        if (retry.ok) return true;
        // A lease or version rejection could mean the first write landed.
        logger.warn("[harness-session-state] form commit retry failed", { status: retry.status });
      }
      throw new ApiFormCommitUnconfirmedError();
    }
    if (args.apiInputPause && res.status === 409) {
      throw new ApiFormCommitUnconfirmedError();
    }
    logger.warn("[harness-session-state] commit failed", { error: res.error });
    return false;
  }
  return true;
}
