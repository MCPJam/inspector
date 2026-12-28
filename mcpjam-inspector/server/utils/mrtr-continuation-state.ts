/**
 * Inspector → Convex client + codec for the hosted **MRTR continuation store**
 * (MCP 2026-07-28 §12.5). Mirrors the FROZEN HTTP contract published by
 * mcpjam-backend PR3a (`/web/mrtr/continuation/*`) BY HAND — the two repos share
 * no codegen, so these types are the inspector-side copy of that table's wire
 * shape.
 *
 * Same bearer-authed fetch shape as `harness-session-state.ts`: the signed-in
 * `userId` / `actorKind` are injected server-side by the backend from the
 * verified bearer and are NEVER sent in the body. Ownership and binding both
 * fail closed at the backend; this client surfaces those failures honestly
 * rather than swallowing them.
 *
 * ## Codec
 *
 * The backend stores an opaque `resumeState` blob. This module owns the
 * serialization of the SDK's data-only {@link MrtrOperationState} into that blob
 * and back, with a strict size cap (a truncated blob would deserialize to a
 * corrupt operation and re-drive the wrong request, so oversized state is
 * REJECTED, never truncated). `requestState` lives inside the state and is
 * therefore inside the blob; it is opaque end to end and MUST NEVER be logged —
 * see {@link redactContinuationForLog}.
 */
import type { MrtrOperationState } from "@mcpjam/sdk";
import {
  MRTR_CONTINUATION_LEASE_TTL_MS,
  MRTR_CONTINUATION_ROUTE_TIMEOUT_MS,
  MRTR_CONTINUATION_TTL_MS,
  MRTR_RESUME_STATE_MAX_BYTES,
} from "../config.js";
import { logger } from "./logger.js";
import { backendFailureText } from "./backend-failure-text.js";
import { bearerAt, type BearerSource } from "./run-bearer.js";
import type {
  MrtrElicitationResponse,
  MrtrOperationMethod,
  MrtrResumePayload,
} from "@/shared/mrtr-continuation";

// ── Wire contract (mirrors mcpjam-backend PR3a — keep in sync by hand) ────────

/** PR3a `mrtrContinuations.status` union. */
export type MrtrContinuationStatus =
  | "awaiting_input"
  | "resuming"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired"
  | "indeterminate";

/** The negotiated protocol era bound to a continuation (opaque to the store). */
export type MrtrNegotiatedEra = string;

/** `create` request body (minus server-injected userId/actorKind). */
export interface CreateContinuationBody {
  continuationId: string;
  projectId: string;
  chatSessionId?: string;
  serverId: string;
  operationId: string;
  operationMethod: MrtrOperationMethod;
  negotiatedEra: MrtrNegotiatedEra;
  /** Opaque server-config + auth-principal binding; re-presented on claim. */
  bindingFingerprint: string;
  /** Opaque encoded {@link MrtrOperationState}. */
  resumeState: string;
  /** Explicit private storage adapter opt-in; ordinary inline caps stay unchanged. */
  privateResumeState?: true;
  round?: number;
  maxRounds?: number;
  ttlMs?: number;
}

export interface CreateContinuationResult {
  continuationId: string;
  status: MrtrContinuationStatus;
  round: number;
  stateVersion: number;
  expiresAt: number;
  createdAt: number;
  idempotent: boolean;
}

/** The `claim` `state` payload (PR3a `claim` → `state`). */
export interface ClaimedContinuationState {
  continuationId: string;
  serverId: string;
  operationId: string;
  operationMethod: MrtrOperationMethod;
  sideEffecting: boolean;
  negotiatedEra: MrtrNegotiatedEra;
  projectId: string;
  chatSessionId?: string;
  /** Opaque encoded {@link MrtrOperationState}. Absent on a terminal row. */
  resumeState?: string;
  currentRoundResponses?: Record<string, MrtrElicitationResponse>;
  round: number;
  maxRounds: number;
  attempt: number;
  /**
   * The record's deadline, when the backend supplies it. The FROZEN PR3a claim
   * payload does not currently guarantee it (only create/resuspend return
   * `expiresAt`), so readers MUST treat absence as "unknown" and never as
   * "expired". Declared here so it flows through automatically if PR3a adds it.
   */
  expiresAt?: number;
}

/** Uniform failure envelope. `status` is the HTTP status the backend returned. */
export type ContinuationCallError = {
  ok: false;
  status: number;
  /** Backend `error` code/string, collapsed to not-found for ownership misses. */
  error: string;
};

type Ok<T> = { ok: true } & T;
export type ContinuationCallResult<T> = Ok<T> | ContinuationCallError;

/**
 * A store call that resolves its bearer when it runs. A bearer that can't be
 * resolved (an exchanged token ran out and no new one could be minted)
 * answers as a failed store call, so callers keep their own failure handling:
 * a resume leg that already went out still ends on its post-wire path.
 */
export function withBearerSource<A extends unknown[], R>(
  source: BearerSource,
  call: (bearer: string, ...args: A) => Promise<R>,
): (...args: A) => Promise<R | ContinuationCallError> {
  return async (...args) => {
    let bearer: string;
    try {
      bearer = await bearerAt(source);
    } catch (error) {
      logger.warn("[mrtr-continuation] bearer unavailable", { error });
      return { ok: false, status: 502, error: "bearer_unavailable" };
    }
    return call(bearer, ...args);
  };
}

// ── HTTP plumbing (mirrors harness-session-state.postSessionState) ────────────

function getConvexHttpUrl(): string {
  const convexHttpUrl = process.env.CONVEX_HTTP_URL;
  if (!convexHttpUrl) {
    throw new Error("CONVEX_HTTP_URL is required for mrtr continuation store");
  }
  return convexHttpUrl;
}

async function postContinuation(
  pathSuffix: string,
  bearer: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: true; payload: any } | ContinuationCallError> {
  const url = new URL(
    `/web/mrtr/continuation/${pathSuffix}`,
    getConvexHttpUrl(),
  ).toString();
  const authorization = bearer.startsWith("Bearer ")
    ? bearer
    : `Bearer ${bearer}`;

  // Bound every call: a stalled Convex request must not park a resume forever.
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(new Error("mrtr continuation route deadline")),
    MRTR_CONTINUATION_ROUTE_TIMEOUT_MS,
  );
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const clearDeadline = () => {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization,
        ...(body.privateResumeState === true
          ? { "x-mcpjam-private-mrtr-state": "1" }
          : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    // Redaction: log the path + the fetch-level exception ONLY — never the
    // request body, which carries the opaque resumeState (and thus
    // requestState). `err` here is a transport error (connection refused, DNS,
    // timeout, abort); it does not contain the body, so surfacing it to
    // Sentry/console is safe and preserves the concrete cause.
    logger.error(`[mrtr-continuation] ${pathSuffix} network error`, err);
    clearDeadline();
    return {
      ok: false,
      status: 502,
      error: "Failed to reach mrtr continuation endpoint",
    };
  }

  // NOTE: the deadline stays armed through the body read and is cleared only
  // below. `fetch` resolves as soon as the response HEADERS arrive, so clearing
  // it here would leave `response.json()` unbounded — a backend or intermediary
  // that sends headers and then stalls the body would hang the call forever
  // despite the documented route bound, parking a resume worker and holding its
  // lease until the continuation expired. Aborting the controller mid-read
  // rejects `json()`, which the catch below reports as a deadline.
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    if (controller.signal.aborted) {
      return {
        ok: false,
        status: 504,
        error: `continuation/${pathSuffix} exceeded the ${MRTR_CONTINUATION_ROUTE_TIMEOUT_MS}ms route deadline while reading the response body`,
      };
    }
    return {
      ok: false,
      status: response.ok ? 502 : response.status,
      error: `continuation/${pathSuffix} returned ${response.status} with non-JSON body`,
    };
  } finally {
    clearDeadline();
  }
  // The existing scrub mutation reports a pending parent as a typed refusal in
  // a 200 envelope. Preserve that refusal instead of misclassifying it as 502.
  if (
    pathSuffix === "scrub" &&
    response.ok &&
    payload?.ok === false &&
    typeof payload.reason === "string" &&
    payload.reason.startsWith("not_terminal:")
  )
    return { ok: false, status: 409, error: "Continuation is still pending" };
  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      status: response.ok ? 502 : response.status,
      error: backendFailureText({
        source: "mrtr-continuation",
        status: response.ok ? 502 : response.status,
        detail: payload?.error,
        fallback: `continuation/${pathSuffix} failed (${response.status})`,
      }),
    };
  }
  return { ok: true, payload };
}

// ── Codec ─────────────────────────────────────────────────────────────────

/** A collected-input codec cap violation (oversized `resumeState`). */
export class MrtrResumeStateTooLargeError extends Error {
  readonly code = "MRTR_RESUME_STATE_TOO_LARGE";
  constructor(readonly bytes: number, readonly cap: number) {
    super(
      `Encoded MRTR resumeState is ${bytes} bytes, over the ${cap}-byte cap.`,
    );
    this.name = "MrtrResumeStateTooLargeError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** The opaque blob is malformed / not a valid encoded state. */
export class MrtrResumeStateDecodeError extends Error {
  readonly code = "MRTR_RESUME_STATE_DECODE";
  constructor(message: string) {
    super(message);
    this.name = "MrtrResumeStateDecodeError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface EncodedResumeState {
  /** Codec version; lets a later change migrate old blobs deterministically. */
  v: 1;
  state: MrtrOperationState;
  /**
   * Epoch ms the operation paused for this round, so the resumed call's span
   * can carry the wait. Absent in blobs written before it was recorded and in
   * the plugin host's, which keep no span.
   */
  suspendedAt?: number;
}

/**
 * Serialize an {@link MrtrOperationState} into the opaque `resumeState` blob.
 * Enforces the byte cap BEFORE the value leaves the process — an oversized
 * operation (e.g. a pathological original-params payload) is rejected here so
 * the store never holds a blob it cannot round-trip.
 */
export function encodeResumeState(
  state: MrtrOperationState,
  maxBytes: number = MRTR_RESUME_STATE_MAX_BYTES,
  suspendedAt?: number,
): string {
  const envelope: EncodedResumeState = {
    v: 1,
    state,
    ...(suspendedAt !== undefined ? { suspendedAt } : {}),
  };
  const encoded = JSON.stringify(envelope);
  const bytes = Buffer.byteLength(encoded, "utf8");
  if (bytes > maxBytes) {
    throw new MrtrResumeStateTooLargeError(bytes, maxBytes);
  }
  return encoded;
}

/**
 * Deserialize the opaque `resumeState` blob back into an
 * {@link MrtrOperationState}. Rejects an oversized blob (defense in depth: a
 * store that somehow held one is not trusted) and a structurally invalid one.
 * Never logs the decoded value.
 */
export function decodeResumeState(
  blob: string,
  maxBytes: number = MRTR_RESUME_STATE_MAX_BYTES,
): MrtrOperationState {
  const bytes = Buffer.byteLength(blob, "utf8");
  if (bytes > maxBytes) {
    throw new MrtrResumeStateTooLargeError(bytes, maxBytes);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    throw new MrtrResumeStateDecodeError("resumeState is not valid JSON");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as EncodedResumeState).v !== 1
  ) {
    throw new MrtrResumeStateDecodeError(
      "resumeState envelope is missing or has an unknown version",
    );
  }
  const { suspendedAt } = parsed as EncodedResumeState;
  if (suspendedAt !== undefined && !Number.isSafeInteger(suspendedAt)) {
    throw new MrtrResumeStateDecodeError("resumeState has an invalid pause time");
  }
  const state = (parsed as EncodedResumeState).state as
    | MrtrOperationState
    | undefined;
  if (
    !state ||
    typeof state.opId !== "string" ||
    typeof state.method !== "string" ||
    typeof state.round !== "number" ||
    typeof state.maxRounds !== "number" ||
    typeof state.originalParams !== "object" ||
    state.originalParams === null ||
    typeof state.pendingInputRequests !== "object" ||
    state.pendingInputRequests === null
  ) {
    throw new MrtrResumeStateDecodeError(
      "resumeState does not decode to a valid MrtrOperationState",
    );
  }
  return state;
}

/**
 * Produce a log-safe view of a continuation. Strips the opaque `resumeState`
 * (and thus `requestState`) and any collected content. Use this — never the raw
 * object — anywhere a continuation is logged.
 */
export function redactContinuationForLog(value: {
  continuationId?: string;
  status?: MrtrContinuationStatus;
  round?: number;
  serverId?: string;
  operationMethod?: MrtrOperationMethod;
}): Record<string, unknown> {
  return {
    continuationId: value.continuationId,
    status: value.status,
    round: value.round,
    serverId: value.serverId,
    operationMethod: value.operationMethod,
  };
}

// ── Client (one function per FROZEN route) ────────────────────────────────

export async function createContinuation(
  bearer: string,
  body: CreateContinuationBody,
  signal?: AbortSignal,
): Promise<ContinuationCallResult<CreateContinuationResult>> {
  const res = await postContinuation(
    "create",
    bearer,
    {
      ...body,
      ttlMs: body.ttlMs ?? MRTR_CONTINUATION_TTL_MS,
    },
    signal,
  );
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    continuationId: String(p.continuationId),
    status: p.status as MrtrContinuationStatus,
    round: Number(p.round ?? 0),
    stateVersion: Number(p.stateVersion ?? 0),
    expiresAt: Number(p.expiresAt ?? 0),
    createdAt: Number(p.createdAt ?? 0),
    idempotent: Boolean(p.idempotent),
  };
}

export async function submitContinuationResponse(
  bearer: string,
  args: MrtrResumePayload & { leaseId?: string },
  signal?: AbortSignal,
): Promise<
  ContinuationCallResult<{
    idempotent: boolean;
    stateVersion?: number;
    reason?: string;
  }>
> {
  const res = await postContinuation(
    "submit-response",
    bearer,
    { ...args },
    signal,
  );
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    idempotent: Boolean(p.idempotent),
    ...(p.stateVersion !== undefined
      ? { stateVersion: Number(p.stateVersion) }
      : {}),
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

export async function claimContinuation(
  bearer: string,
  args: {
    continuationId: string;
    bindingFingerprint: string;
    leaseId: string;
    leasedBy?: string;
    leaseTtlMs?: number;
    expectedStateVersion?: number;
    requireLivePreWireLease?: true;
  },
  signal?: AbortSignal,
): Promise<
  ContinuationCallResult<{
    state: ClaimedContinuationState | null;
    status: MrtrContinuationStatus;
    stateVersion: number;
    reason?: string;
  }>
> {
  const res = await postContinuation(
    "claim",
    bearer,
    {
      ...args,
      leaseTtlMs: args.leaseTtlMs ?? MRTR_CONTINUATION_LEASE_TTL_MS,
    },
    signal,
  );
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    state: (p.state ?? null) as ClaimedContinuationState | null,
    status: p.status as MrtrContinuationStatus,
    stateVersion: Number(p.stateVersion ?? 0),
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

export async function heartbeatContinuation(
  bearer: string,
  args: { continuationId: string; leaseId: string; leaseTtlMs?: number },
): Promise<ContinuationCallResult<{ extended: boolean }>> {
  const res = await postContinuation("heartbeat", bearer, {
    ...args,
    leaseTtlMs: args.leaseTtlMs ?? MRTR_CONTINUATION_LEASE_TTL_MS,
  });
  if (!res.ok) return res;
  return { ok: true, extended: Boolean(res.payload.extended) };
}

export async function markContinuationWireStarted(
  bearer: string,
  args: { continuationId: string; leaseId: string },
  signal?: AbortSignal,
): Promise<ContinuationCallResult<{ attempt: number }>> {
  const res = await postContinuation("mark-wire-started", bearer, args, signal);
  if (!res.ok) return res;
  return { ok: true, attempt: Number(res.payload.attempt ?? 0) };
}

export async function resuspendContinuation(
  bearer: string,
  args: {
    continuationId: string;
    leaseId: string;
    expectedStateVersion: number;
    round: number;
    resumeState: string;
    privateResumeState?: true;
    pendingInputRequests?: Array<{ key: string; mode: "form"; message: string; requestedSchema: unknown }>;
    ttlMs?: number;
  },
  signal?: AbortSignal,
): Promise<
  ContinuationCallResult<{
    status: MrtrContinuationStatus;
    round: number;
    stateVersion: number;
    expiresAt: number;
  }>
> {
  const res = await postContinuation(
    "resuspend",
    bearer,
    { ...args, ttlMs: args.ttlMs ?? MRTR_CONTINUATION_TTL_MS },
    signal,
  );
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    status: p.status as MrtrContinuationStatus,
    round: Number(p.round ?? 0),
    stateVersion: Number(p.stateVersion ?? 0),
    expiresAt: Number(p.expiresAt ?? 0),
  };
}

export async function finalizeContinuation(
  bearer: string,
  args: {
    continuationId: string;
    leaseId: string;
    expectedStateVersion: number;
    status: "completed" | "failed";
    terminalReason?: string;
    apiInputResultJson?: string;
  },
  signal?: AbortSignal,
): Promise<
  ContinuationCallResult<{
    stateVersion: number;
    status: MrtrContinuationStatus;
  }>
> {
  const res = await postContinuation("finalize", bearer, args, signal);
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    stateVersion: Number(p.stateVersion ?? 0),
    status: p.status as MrtrContinuationStatus,
  };
}

export async function releaseContinuation(
  bearer: string,
  args: { continuationId: string; leaseId: string },
): Promise<
  ContinuationCallResult<{ status: MrtrContinuationStatus; reason?: string }>
> {
  const res = await postContinuation("release", bearer, args);
  if (!res.ok) {
    logger.warn("[mrtr-continuation] release failed", { error: res.error });
    return res;
  }
  const p = res.payload;
  return {
    ok: true,
    status: p.status as MrtrContinuationStatus,
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

export async function cancelContinuation(
  bearer: string,
  args: { continuationId: string; reason?: string },
): Promise<
  ContinuationCallResult<{ status: MrtrContinuationStatus; reason?: string }>
> {
  const res = await postContinuation("cancel", bearer, args);
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    status: p.status as MrtrContinuationStatus,
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

export async function scrubContinuation(
  bearer: string,
  args: { continuationId: string },
): Promise<ContinuationCallResult<{ reason?: string }>> {
  const res = await postContinuation("scrub", bearer, args);
  if (!res.ok) return res;
  const p = res.payload;
  return {
    ok: true,
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

/**
 * When the operation in a blob {@link decodeResumeState} accepted paused, or
 * undefined when the blob does not say.
 */
export function resumeStateSuspendedAt(blob: string): number | undefined {
  try {
    const { suspendedAt } = JSON.parse(blob) as Partial<EncodedResumeState>;
    return Number.isSafeInteger(suspendedAt) ? suspendedAt : undefined;
  } catch {
    // Decoded once already; a blob that no longer parses has no time.
    return undefined;
  }
}
