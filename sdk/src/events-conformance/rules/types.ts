/**
 * What a rule check is made of. Each check (`events-1` …) reads the server in
 * `observe` and judges what it read in `grade`. `grade` is a pure function of
 * the observation: the Lean model of the same rule
 * (`sdk/verification/Conformance/Events*.lean`) grades the same observations,
 * and `sdk/tests/verification` fails when the two disagree.
 */
import type { ConformanceInputKey } from "../../conformance-input.js";
import type { DeliveryMode } from "../../events/profiles.js";
import type { EventsRequestMethod } from "../../mcp-client-manager/events-ext.js";
import type { EventsConformanceReceiverPort } from "../receiver.js";
import type {
  EventsCheckStrength,
  EventsConformanceModeTarget,
} from "../types.js";

export type EventsRuleCheckId = `events-${number}`;

/** A verdict, spelled as `Verdict.wire` in `sdk/verification/Conformance/Verdict.lean`. */
export type RuleVerdict =
  "passed" | "failed" | "could-not-run" | "not-applicable";

export interface RuleGrade {
  verdict: RuleVerdict;
  /** What was observed, in one sentence. Never contains a secret. */
  message: string;
}

/** How `events/list` answered before any check ran. */
export type RuleListOutcome =
  | { kind: "ok" }
  | { kind: "error"; code: number | null }
  | { kind: "not-called" };

/** What every rule check depends on: the connection and the event catalog. */
export interface RuleSetup {
  /** The negotiated MCP revision, or null when the connection reported none. */
  protocolVersion: string | null;
  /** The server declared `io.modelcontextprotocol/events`. */
  declared: boolean;
  list: RuleListOutcome;
  /** An event type offers a delivery mode the check can use. */
  modeOffered: boolean;
}

/** Why a request got no result. */
export interface RuleRefusal {
  /** The JSON-RPC code, or null when the answer had none. */
  code: number | null;
  message: string;
  /** It was an HTTP 401: the server wants a login, or did not take the run's. */
  unauthorized?: true;
}

/** A JSON-RPC answer to one probe: the result as sent, or the error. */
export type RuleReply =
  | { ok: true; result: Record<string, unknown> }
  | ({ ok: false; data?: unknown } & RuleRefusal);

export interface RuleEventType {
  name: string;
  delivery: readonly string[];
  /** The descriptor as `events/list` sent it. */
  descriptor: Record<string, unknown>;
}

/** A type alias, not an interface, so it spreads and passes as request params. */
export type RuleTarget = {
  name: string;
  arguments: Record<string, unknown>;
};

export interface RuleStreamMessage {
  /** `notifications/events/…` */
  method: string;
  params: Record<string, unknown>;
  /** `Date.now()` on arrival. */
  at: number;
}

export type RuleStreamEnd =
  | { kind: "result"; result: Record<string, unknown> }
  | ({ kind: "error" } & RuleRefusal)
  /** By the check, or by the server with no final answer. */
  | { kind: "closed" };

/** One open `events/stream` request and everything it has delivered. */
export interface RuleStream {
  readonly openedAt: number;
  readonly messages: readonly RuleStreamMessage[];
  /** Set once the request ends by itself or `close` ends it. */
  readonly end: RuleStreamEnd | undefined;
  /**
   * The first message from `from` on that matches, or undefined after
   * `timeoutMs` or once the stream has ended.
   */
  waitFor(
    matches: (message: RuleStreamMessage) => boolean,
    timeoutMs: number,
    from?: number
  ): Promise<RuleStreamMessage | undefined>;
  /** Resolves when the request ends by itself, or undefined after `timeoutMs`. */
  waitForEnd(timeoutMs: number): Promise<RuleStreamEnd | undefined>;
  close(): Promise<void>;
}

export interface RuleContext {
  /** The event type this check probes, chosen for the modes it can use. */
  target: RuleTarget;
  /** The check's delivery modes that this event type offers. Never empty. */
  modes: readonly DeliveryMode[];
  eventTypes: readonly RuleEventType[];
  /** This check's own event and trigger, when the run names them. */
  input?: EventsConformanceModeTarget;
  /**
   * For a check that {@link EventsRuleCheck.namesOffLimits}: what the run says
   * this caller may not subscribe to.
   */
  offLimits?: RuleTarget;
  /** Where webhook deliveries land, when the run has a receiver. */
  receiver?: EventsConformanceReceiverPort;
  /** How many missed events the user says the server replays at most. */
  replayLimit?: number;
  /** The run names a trigger, so the check can make the server publish events. */
  canTrigger: boolean;
  /** Remaining time in the run, read again before each wait. */
  readonly eventWaitMs: number;
  /** Replays and retries belong to the check that first saw this event. */
  claimEvent?(eventId: string): boolean;
  signal: AbortSignal;
  /** One `events/*` request that carries exactly `params`. */
  request(
    method: EventsRequestMethod,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<RuleReply>;
  /**
   * Give `use` the `request` of a second connection to the same server, one
   * that sends no login. Throws {@link RuleCouldNotRun} when the server does
   * not let such a caller connect, or does not declare Events to it.
   */
  withoutLogin<T>(
    use: (request: RuleContext["request"]) => Promise<T>
  ): Promise<T>;
  /** Open `events/stream` with exactly `params` and record what arrives. */
  openStream(params: Record<string, unknown>): RuleStream;
  /** Run the trigger the run names, if any, to make the server publish an event. */
  trigger(): Promise<void>;
  /** Wait `ms`, or less when the run is cancelled. */
  sleep(ms: number): Promise<void>;
  /** Runs after the check, whatever its verdict. */
  addCleanup(run: () => Promise<void>): void;
}

export interface EventsRuleCheck<Observation = unknown> {
  id: EventsRuleCheckId;
  title: string;
  /** What the Inspector shows under the title when the check's row is open. */
  description?: string;
  /** Lines of `specification/beta/events/events.mdx` that state the rule. */
  specLines: string;
  /**
   * The spec's word for the rule, MUST when left out. `grade` says `failed`
   * when a rule is broken, and the run reports a broken SHOULD as a warning.
   */
  strength?: EventsCheckStrength;
  /** The delivery modes the check can use. It runs when an event type offers one. */
  modes: readonly DeliveryMode[];
  /** The check cannot judge anything without a webhook receiver. */
  needsReceiver?: boolean;
  /** The check judges webhook delivery too when the run has a receiver. */
  usesReceiver?: boolean;
  /** The check waits for a fresh event, so the run's trigger helps it. */
  usesTrigger?: boolean;
  /**
   * The event and arguments a run names for this check are ones the caller may
   * not use. The check gets them as `offLimits`, and its `target` as usual. It
   * is skipped when the server would refuse them to any caller.
   */
  namesOffLimits?: boolean;
  /** The check tests the server's replay limit, which only the user can tell it. */
  takesReplayLimit?: boolean;
  observe(ctx: RuleContext): Promise<Observation>;
  grade(observation: Observation): RuleGrade;
}

/** Thrown by `observe` when the run showed nothing about the rule. */
export class RuleCouldNotRun extends Error {
  constructor(
    message: string,
    /** What the run's setup lacks, when that is why. The check is then a skip. */
    readonly missingInput?: ConformanceInputKey
  ) {
    super(message);
  }
}
