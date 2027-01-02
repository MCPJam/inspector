/**
 * The step contract of the MCP Events coordinator (contract C9) and the pure
 * rules it applies: options and defaults, step outcomes, receiver-slot and
 * poll-batch keys, refresh and backoff schedules, failure classification and
 * patch application. Nothing here performs I/O; `coordinator.ts` re-exports
 * the public names.
 */

import { isAuthError } from "../mcp-client-manager/errors.js";
import {
  classifyEventsRpcError,
  isInvalidEventsPayloadError,
} from "../mcp-client-manager/events-ext-guards.js";
import { DELIVERY_ERROR_CATEGORIES } from "../mcp-client-manager/events-ext-schemas.js";
import { redactWebhookSecretsInText } from "../mcp-client-manager/rpc-log-redaction.js";
import { canonicalJson, sha256Hex } from "../contract/canonical.js";
import {
  InboxBackpressureError,
  type EventsRpcPort,
  type InboxPort,
  type SubscriptionFailure,
  type SubscriptionPatch,
  type SubscriptionRecord,
} from "./types.js";

export interface EventsCoordinatorOptions {
  clock?: { now(): number };
  /** Resolve the MCP port for a subscription's connection binding. */
  rpc(record: SubscriptionRecord): Promise<EventsRpcPort>;
  /** The inbox for a subscription's project. */
  inbox(record: SubscriptionRecord): Promise<InboxPort>;
  /** Poll pages drained per step before yielding (fairness). Default 5. */
  maxPagesPerStep?: number;
  /** Default poll interval when the server gives no `nextPollMs`. 30 s. */
  defaultPollMs?: number;
  /** Health-check cadence for `refreshBefore: null` grants. 6 h. */
  healthCheckIntervalMs?: number;
  /**
   * The longest a refresh can be in flight — after an unsubscribe the keeper
   * unsubscribes once more after this window, in case a refresh already on
   * the wire resurrects the subscription (contract C4). 2 min.
   */
  lateRefreshWindowMs?: number;
  /** Retry cap for transient failures. 30 min. */
  maxBackoffMs?: number;
  /** `challenge_failed` attempts before giving up. 5. */
  maxChallengeFailures?: number;
  /** `maxEvents` sent on poll. Server default when omitted. */
  maxEventsPerPoll?: number;
  /**
   * `ttlMs` requested on subscribe when the record names none. MCPJam's own
   * choice, not a host fact. Default {@link MCPJAM_REQUESTED_TTL_MS}.
   */
  defaultTtlMs?: number | null;
}

/** The subscription lifetime MCPJam requests; servers may clamp it. */
export const MCPJAM_REQUESTED_TTL_MS = 60 * 60 * 1000;

export interface StepOutcome {
  patch: SubscriptionPatch;
  nextActionAt: number;
  /** Events appended to the inbox during this step. */
  appended: number;
  /** What happened, for the caller's log line. Never contains secrets. */
  action: StepAction;
  failure?: SubscriptionFailure;
}

export type StepAction =
  | "idle"
  | "restarting"
  | "subscribed"
  | "refreshed"
  | "rotated"
  | "polled"
  | "unsubscribed"
  | "removal_settled"
  | "paused"
  | "failed";

/** A time far enough in the future to mean "nothing to do". */
export const IDLE_NEXT_ACTION_AT = Number.MAX_SAFE_INTEGER;

export const COORDINATOR_DEFAULTS = {
  maxPagesPerStep: 5,
  defaultPollMs: 30_000,
  healthCheckIntervalMs: 6 * 60 * 60 * 1000,
  lateRefreshWindowMs: 2 * 60 * 1000,
  maxBackoffMs: 30 * 60 * 1000,
  maxChallengeFailures: 5,
};

/** The options a coordinator runs with: every default filled in. */
export type ResolvedCoordinatorOptions = EventsCoordinatorOptions &
  typeof COORDINATOR_DEFAULTS & { clock: { now(): number } };

export const BASE_BACKOFF_MS = 5_000;

/**
 * Replacements of an expired slot one step may chain (a replayed allocation
 * can itself come back expired). Removal walks further: see
 * `unrecordedAllocations` in `coordinator-removal.ts`.
 */
export const MAX_SLOT_REPLACEMENTS_PER_STEP = 3;
export const MAX_UNRECORDED_SLOTS = 16;

/**
 * The idempotency key of one receiver slot incarnation (contract C3): the
 * subscription's first slot (`replaces: null`), or the slot that replaces the
 * expired `replaces`.
 *
 * It is derived only from what the registry held BEFORE the allocation —
 * never from the generation — so when the commit of a step that allocated is
 * lost (a crash, a lost response, a user edit that wins the compare-and-set),
 * the retry asks for the same incarnation and the inbox answers with the same
 * slot, URL and secret. A fresh URL would be a different upstream
 * subscription that nothing records and so nothing ever unsubscribes.
 */
export function computeSlotAllocationKey(args: {
  logicalSubscriptionId: string;
  replaces: string | null;
}): string {
  return sha256Hex(
    canonicalJson({
      v: 1,
      kind: "slot-allocation",
      logicalSubscriptionId: args.logicalSubscriptionId,
      replaces: args.replaces,
    })
  );
}

/**
 * When to refresh a webhook grant: `max(60 s, 10% of the remaining grant)`
 * before `refreshBefore`, never in the past, and on the health-check cadence
 * for a no-expiry grant. The lead is capped at half the remaining grant, so a
 * grant of 2 min or less is refreshed at its midpoint instead of about once a
 * second. The 1 s floor shrinks to half the remaining grant for a grant
 * shorter than 2 s, so the refresh still lands before it expires.
 */
export function computeRefreshAt(args: {
  now: number;
  refreshBefore: number | null;
  healthCheckIntervalMs: number;
}): number {
  if (args.refreshBefore === null) {
    return args.now + args.healthCheckIntervalMs;
  }
  const remaining = args.refreshBefore - args.now;
  if (remaining <= 0) return args.now;
  const lead = Math.min(
    Math.max(60_000, Math.floor(remaining * 0.1)),
    Math.ceil(remaining / 2)
  );
  const floor = Math.min(1_000, Math.floor(remaining / 2));
  return Math.max(args.now + floor, args.refreshBefore - lead);
}

/**
 * When to retry a failed step. A live webhook grant MUST be refreshed before
 * `refreshBefore`, so a backoff that would land past it is cut to half the
 * remaining grant. Halving keeps every retry before the deadline and adds at
 * most about log2(remaining ms) attempts. Past the deadline, with no expiry,
 * or with under 2 ms left, the backoff stands.
 */
export function computeRetryAt(args: {
  now: number;
  backoffMs: number;
  refreshBefore?: number | null;
}): number {
  const retryAt = args.now + args.backoffMs;
  if (args.refreshBefore == null || args.now >= args.refreshBefore) {
    return retryAt;
  }
  const halfRemaining = Math.floor((args.refreshBefore - args.now) / 2);
  if (halfRemaining === 0) return retryAt;
  return Math.min(retryAt, args.now + halfRemaining);
}

/** Exponential backoff shared in spirit with tasks' pure backoff helpers. */
export function computeBackoffMs(
  failures: number,
  maxBackoffMs: number
): number {
  const exponent = Math.min(Math.max(failures - 1, 0), 20);
  return Math.min(maxBackoffMs, BASE_BACKOFF_MS * 2 ** exponent);
}

export function parseRefreshBefore(
  value: string | null | undefined
): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Classify a failure as terminal, auth-lost or retryable. Every failure is
 * exactly one of these — there is no "retry forever" path for anything that
 * a retry cannot fix.
 *
 * The message usually comes from the server and is stored on the
 * subscription and shown to project members, so it is redacted first: every
 * `whsec_…` string, and each of `secrets` (the signing secrets this step
 * sent) even when quoted without its prefix.
 */
export function classifyStepFailure(
  method: string,
  error: unknown,
  now: number,
  secrets: readonly (string | undefined)[] = []
): SubscriptionFailure & { authLost: boolean } {
  const failure = classifyUnredacted(method, error, now);
  const message = redactWebhookSecretsInText(failure.message, secrets);
  return {
    ...failure,
    message: message.length > 300 ? `${message.slice(0, 300)}…` : message,
  };
}

const CALLBACK_REASONS: ReadonlySet<string> = new Set(
  DELIVERY_ERROR_CATEGORIES
);

/**
 * `data.reason` is the server's text, and `kind` is stored and shown like the
 * message, so only the draft's own categories reach it.
 */
function callbackFailureKind(reason: unknown): string {
  return typeof reason === "string" && CALLBACK_REASONS.has(reason)
    ? `callback_${reason}`
    : "callback_error";
}

function classifyUnredacted(
  method: string,
  error: unknown,
  now: number
): SubscriptionFailure & { authLost: boolean } {
  if (error instanceof InboxBackpressureError) {
    return {
      kind: "inbox_backpressure",
      message: describe(error),
      at: now,
      retryable: true,
      authLost: false,
    };
  }
  const classified = classifyEventsRpcError(method, error);
  if (classified) {
    const reason = (classified.data as { reason?: unknown } | undefined)
      ?.reason;
    const kind =
      classified.kind === "CallbackEndpointError"
        ? callbackFailureKind(reason)
        : classified.kind;
    return {
      kind,
      message: classified.message || describe(error),
      at: now,
      // challenge_failed is retried a bounded number of times by the caller.
      retryable:
        classified.retryable ||
        (classified.kind === "CallbackEndpointError" &&
          reason === "challenge_failed"),
      authLost: classified.kind === "Forbidden",
    };
  }
  if (isAuthError(error).isAuth) {
    return {
      kind: "authorization_lost",
      message: describe(error),
      at: now,
      retryable: false,
      authLost: true,
    };
  }
  if (isInvalidEventsPayloadError(error)) {
    return {
      kind: "invalid_server_response",
      message: describe(error),
      at: now,
      retryable: true,
      authLost: false,
    };
  }
  // Network failures, timeouts, 5xx: the OUTCOME is unknown. Every events
  // request is safe to repeat with the same key (subscribe is idempotent,
  // poll re-reads from the persisted cursor), so unknown means retry.
  return {
    kind: "transient",
    message: describe(error),
    at: now,
    retryable: true,
    authLost: false,
  };
}

/** Deterministic batch id: the same page re-appended is the same batch. */
export function computePollBatchId(args: {
  logicalSubscriptionId: string;
  generation: number;
  cursorBefore: string | null;
  eventIds: string[];
  gap: boolean;
}): string {
  return sha256Hex(canonicalJson({ v: 1, kind: "poll-batch", ...args }));
}

/** Apply a step patch to a record (for local stores and tests). */
export function applySubscriptionPatch(
  record: SubscriptionRecord,
  outcome: Pick<StepOutcome, "patch" | "nextActionAt">
): SubscriptionRecord {
  const next: SubscriptionRecord = {
    ...record,
    nextActionAt: outcome.nextActionAt,
  };
  for (const [key, value] of Object.entries(outcome.patch)) {
    if (value === undefined) {
      Reflect.deleteProperty(next, key);
    } else {
      Reflect.set(next, key, value);
    }
  }
  return next;
}
