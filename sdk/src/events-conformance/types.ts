/**
 * MCP Events conformance — profile-aware, MUST vs SHOULD.
 *
 * Every result names its PROFILE (an {@link EventsProfileId}: Beta, the
 * pinned draft or a dated ChatGPT surface), each check's STRENGTH (a MUST
 * violation fails the run, a SHOULD violation only warns), and the protocol
 * pin the run used. Checks that would fail
 * behaviour the draft ALLOWS are written to pass the allowed alternatives:
 * consent by any of the four methods, a second unsubscribe answering either
 * `{}` or NotFound, a grant clamped UP to a server minimum.
 */

import type {
  ConformanceRunOutcome,
  ConformanceSkipReason,
} from "../conformance-outcome.js";
import type { DeliveryMode, EventsProfileId } from "../events/profiles.js";
import type { EventsRuleCheckId } from "./rules/types.js";

export const EVENTS_CHECK_IDS = [
  "events-capability-declared",
  "events-list-shape",
  "events-poll-null-cursor",
  "events-poll-delivery",
  "events-subscribe-rejects-http-callback",
  "events-subscribe-rejects-invalid-secret",
  "events-subscribe-result-shape",
  "events-subscribe-idempotent",
  "events-granted-lifetime",
  "events-no-expiry-only-when-requested",
  "events-receiver-consent",
  "events-consent-failure-blocks-delivery",
  "events-no-redirect-follow",
  "events-private-callback-rejected",
  "events-delivery-signature",
  "events-webhook-id-equals-event-id",
  "events-webhook-message-id",
  "events-subscription-id-header",
  "events-delivery-content-type",
  "events-delivery-body-size",
  "events-unsubscribe-twice",
  "events-push-delivery",
  "events-push-heartbeat",
  "chatgpt-readiness-webhook-listed",
  "chatgpt-readiness-protocol-version",
  "chatgpt-readiness-transport",
] as const;

export type EventsCheckId = (typeof EVENTS_CHECK_IDS)[number];

/**
 * Checks that subscribe a webhook with the server and receive deliveries. They
 * register state on the server, so they run only when a person starts a run.
 */
export const EVENTS_WEBHOOK_CHECK_IDS = [
  "events-subscribe-rejects-http-callback",
  "events-subscribe-rejects-invalid-secret",
  "events-subscribe-result-shape",
  "events-subscribe-idempotent",
  "events-granted-lifetime",
  "events-no-expiry-only-when-requested",
  "events-receiver-consent",
  "events-consent-failure-blocks-delivery",
  "events-no-redirect-follow",
  "events-private-callback-rejected",
  "events-delivery-signature",
  "events-webhook-id-equals-event-id",
  "events-webhook-message-id",
  "events-subscription-id-header",
  "events-delivery-content-type",
  "events-delivery-body-size",
  "events-unsubscribe-twice",
] as const satisfies readonly EventsCheckId[];

export type EventsWebhookCheckId = (typeof EVENTS_WEBHOOK_CHECK_IDS)[number];

export const EVENTS_POLL_CHECK_IDS = [
  "events-poll-null-cursor",
  "events-poll-delivery",
] as const satisfies readonly EventsCheckId[];

export const EVENTS_PUSH_CHECK_IDS = [
  "events-push-delivery",
  "events-push-heartbeat",
] as const satisfies readonly EventsCheckId[];

export const EVENTS_WEBHOOK_DELIVERY_CHECK_IDS = [
  "events-delivery-signature",
  "events-webhook-id-equals-event-id",
  "events-webhook-message-id",
  "events-subscription-id-header",
  "events-delivery-content-type",
  "events-delivery-body-size",
] as const satisfies readonly EventsCheckId[];

export type EventsConformanceTrigger =
  | { kind: "wait" }
  | {
      kind: "tool";
      toolName: string;
      arguments?: Record<string, unknown>;
      /** Optional delay in ms after listeners are ready before calling the tool. */
      delayMs?: number;
    }
  | {
      kind: "url";
      url: string;
      headers?: Record<string, string>;
      body?: Record<string, unknown>;
      timeoutMs?: number;
      /** Optional delay in ms after listeners are ready before sending the POST. */
      delayMs?: number;
    };

/** The biggest replay limit a check tests: it makes the server publish one event more. */
export const MAX_REPLAY_LIMIT = 1_000;

export interface EventsConformanceModeTarget {
  eventName: string;
  arguments?: Record<string, unknown>;
  trigger?: EventsConformanceTrigger;
  /** @deprecated Configure the timeout on the run instead of individual targets. */
  waitForEventMs?: number;
  /** How many missed events the server replays at most (1 to 1000), for the check that tests it. */
  replayLimit?: number;
}

export type EventsConformanceTargets = Partial<
  Record<DeliveryMode, EventsConformanceModeTarget>
>;

export type EventsConformanceTriggerStatus =
  | "pending"
  | "started"
  | "completed"
  | "uncertain"
  | "skipped_wait"
  | "cancelled";

export interface EventsConformanceTriggerJournalEntry {
  groupId: string;
  modes: DeliveryMode[];
  eventName: string;
  triggerKind: "wait" | "tool" | "url" | "callback";
  /** Safe display label (tool name or URL origin — never paths, queries, or headers). */
  label: string;
  status: EventsConformanceTriggerStatus;
  startedAt?: number;
  finishedAt?: number;
  /** Safe summary when trigger outcome is uncertain or failed. Never contains secrets. */
  note?: string;
}

export interface EventsConformanceActionPreview {
  groupId: string;
  modes: DeliveryMode[];
  eventName: string;
  triggerKind: "wait" | "tool" | "url" | "callback" | "none";
  /** Safe display label (tool name or URL origin). */
  label: string;
  /** True when executing this group sends an outbound tool call or HTTP POST. */
  sendsRequest: boolean;
}

export interface EventsConformanceDeliveryEvidence {
  mode: DeliveryMode;
  eventName: string;
  eventId?: string;
  timestamp?: string;
  receivedAt: number;
  data?: Record<string, unknown>;
  contentType?: string;
  bodyBytes?: number;
  webhookId?: string;
}

export type EventsConformanceProgressEvent =
  | {
      phase: "modes_ready";
      groupId: string;
      modes: DeliveryMode[];
      eventName: string;
      triggerKind: "wait" | "tool" | "url" | "callback";
      label: string;
    }
  | {
      phase: "trigger_started";
      groupId: string;
      modes: DeliveryMode[];
      eventName: string;
      triggerKind: "tool" | "url" | "callback";
      label: string;
    }
  | {
      phase: "trigger_finished";
      groupId: string;
      status: "completed" | "uncertain";
      note?: string;
    }
  | {
      phase: "delivery_observed";
      mode: DeliveryMode;
      evidence: EventsConformanceDeliveryEvidence;
    };

export type EventsCheckStrength = "MUST" | "SHOULD";

/**
 * `warned` is a SHOULD violation: reported, never a failure. A MUST
 * violation is `failed`.
 */
export type EventsCheckStatus = "passed" | "failed" | "warned" | "skipped";

export interface EventsCheckResult {
  /** An original check, or a rule check (`events-1` …) when those run. */
  id: EventsCheckId | EventsRuleCheckId;
  title: string;
  strength: EventsCheckStrength;
  status: EventsCheckStatus;
  skipReason?: ConformanceSkipReason;
  /** What was observed, or why it could not run. Never contains secrets. */
  message: string;
  details?: Record<string, unknown>;
  durationMs: number;
}

export interface EventsConformanceResult {
  profile: EventsProfileId;
  /** The negotiated protocol version the checks ran on. */
  protocolVersion?: string;
  outcome: ConformanceRunOutcome;
  /** True when the selected checks establish a passing result. */
  passed: boolean;
  /** Local development settings for context. Only checks affect the grade. */
  overrides: Array<"insecure-local-receiver">;
  checks: EventsCheckResult[];
  summary: { passed: number; failed: number; warned: number; skipped: number };
  target: string;
  durationMs: number;
  /** Independent per-check evidence. Legacy runs keep their mode-keyed fields. */
  httpCallbackAccepted?: boolean;
  byCheck?: Partial<
    Record<
      EventsCheckId,
      {
        eventName: string;
        mode: DeliveryMode;
        trigger?: EventsConformanceTriggerJournalEntry;
        delivery?: EventsConformanceDeliveryEvidence;
      }
    >
  >;
  /** Selected event per delivery mode for this run. */
  selectedTargets?: Partial<Record<DeliveryMode, { eventName: string }>>;
  /** Trigger attempts journaled during this run (never contains secrets). */
  triggers?: EventsConformanceTriggerJournalEntry[];
  /** Observed fresh delivery evidence per mode (never contains secrets). */
  deliveries?: Partial<Record<DeliveryMode, EventsConformanceDeliveryEvidence>>;
  /** Any cleanup errors recorded during bounded teardown. */
  cleanupErrors?: string[];
  /** The client lost the result stream before receiving the final report. */
  streamFailed?: boolean;
  /** True when the run was stopped via its AbortSignal. */
  cancelled?: boolean;
  /** The run deadline was reached before the checks finished. */
  timedOut?: boolean;
}
