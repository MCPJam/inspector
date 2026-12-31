/**
 * The MCP Events conformance runner.
 *
 * Runs against an ALREADY-CONNECTED `MCPClientManager` (so CLI, hosted/local
 * Inspector, and tests reuse their own connection setup) and, for webhook
 * checks, an async {@link EventsConformanceReceiverPort}. Every subscription
 * and temporary push stream it creates is torn down within a bounded cleanup
 * window before returning, including after cancellation or timeout.
 */

import { eventsCheckInputsSchema, eventsModeTargetSchema, replayLimitSchema } from "./check-inputs.js";
import { needsSetupDetails } from "../conformance-input.js";
import { EVENTS_CHECK_TITLES as TITLES, planEventsChecks } from "./catalog.js";
import { CONFORMANCE_EVENTS_ENV, conformanceEventsEnabled } from "./flag.js";
import type { EventsRuleCheckId } from "./rule-checks.js";
import { runEventsRuleConformance } from "./rule-runner.js";
import { decideConformanceOutcome } from "../conformance-outcome.js";
import { canonicalJson } from "../contract/canonical.js";
import type { EventDescriptorWire } from "../mcp-client-manager/events-ext-schemas.js";
import { EVENT_DELIVERY_MODES } from "../mcp-client-manager/events-ext-schemas.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import {
  BETA_PROFILE_ID,
  getEventsProfile,
  hasEventsProfileCapability,
  isChatgptProfileId,
  type DeliveryMode,
  type EventsProfileId,
} from "../events/profiles.js";
import { captureConformanceRun } from "../telemetry.js";
import { readServerEventTypes } from "../server-list-reads.js";
import {
  runDeliveryGroups,
  runPushHeartbeatCheck,
  type DeliveryGroupTarget,
} from "./delivery-groups.js";
import {
  preparePollListener,
  runBoundedCleanup,
  type PreparedPollListener,
} from "./delivery-watchers.js";
import type { EventsConformanceReceiverPort } from "./receiver.js";
import {
  checkedDelay,
  resolveAutoEventForMode,
  type ResolvedConformanceTrigger,
} from "./triggers.js";
import {
  EVENTS_CHECK_IDS,
  EVENTS_POLL_CHECK_IDS,
  EVENTS_PUSH_CHECK_IDS,
  EVENTS_WEBHOOK_CHECK_IDS,
  EVENTS_WEBHOOK_DELIVERY_CHECK_IDS,
  type EventsCheckId,
  type EventsCheckResult,
  type EventsConformanceDeliveryEvidence,
  type EventsConformanceProgressEvent,
  type EventsConformanceResult,
  type EventsConformanceTargets,
  type EventsConformanceTriggerJournalEntry,
} from "./types.js";
import {
  runWebhookSecurityProbes,
  runWebhookSetupAndStaticProbes,
  type MainWebhookState,
  type WebhookProbeContext,
} from "./webhook-checks.js";

import { createEventsDeadline } from "./deadline.js";
import { interruptedEventsResult, strengthFor } from "./interrupted.js";
import { orderedCheckpoints, scheduleEventsChecks } from "./schedule.js";

export interface EventsConformanceConfig {
  manager: MCPClientManager;
  serverId: string;
  profile: EventsProfileId;
  /** Where webhook checks deliver. Static URL probes also run without a receiver. */
  receiver?: EventsConformanceReceiverPort;
  /** Explicit per-mode event selection, subscription arguments, and triggers. */
  targets?: EventsConformanceTargets;
  /** Opt in to explicit, independent events and actions per check. */
  checkInputs?: Partial<Record<EventsCheckId | EventsRuleCheckId, import("./types.js").EventsConformanceModeTarget>>;
  /** Legacy subscription arguments per event name (used when `targets` omits a mode). */
  eventArguments?: Record<string, Record<string, unknown>>;
  /** Legacy trigger callback (used when `targets` omits a mode's trigger). */
  triggerEvent?: (eventName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<void>;
  /** Total budget for this run, including setup, in seconds. Defaults to 300. */
  runTimeoutSeconds?: number;
  /** A parent run may already have spent part of the budget. */
  remainingRunTimeoutMs?: number;
  /** @deprecated Ignored. Event delivery uses the run deadline. */
  waitForEventMs?: number;
  /**
   * How many missed events the server replays at most, from 1 to 1000.
   * `events-5` makes one event more than that, and is skipped without it.
   */
  replayLimit?: number;
  /** Selected checks; default = all except `events-push-heartbeat`. */
  checkIds?: (EventsCheckId | EventsRuleCheckId)[];
  /**
   * Run the rule checks (`events-1` …) in place of the original ones. Default:
   * the `MCPJAM_CONFORMANCE_EVENTS_ENABLED` environment variable.
   */
  ruleChecks?: boolean;
  /**
   * Also run the rule checks that can only read a push stream and the ones for
   * a SHOULD rule. Default: the `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS`
   * environment variable.
   */
  pushAndShoulds?: boolean;
  /**
   * The delivery modes a rule check may use. Default: all of them. A host that
   * cannot hold a push stream open leaves `push` out.
   */
  deliveryModes?: readonly DeliveryMode[];
  /** `events-push-heartbeat` wait window. Default 65 s. */
  pushHeartbeatWaitMs?: number;
  /** Single cancellation signal for the entire run. */
  signal?: AbortSignal;
  /** Bounded teardown timeout in ms. Default 5 s. */
  cleanupTimeoutMs?: number;
  /** Injectable fetch for URL triggers (hosted Inspector injects SSRF-guarded fetch). */
  triggerFetch?: typeof fetch;
  /** @internal Persist the check before the next side effect and recheck ownership after delays. */
  onCheckComplete?: (partial: EventsConformanceResult) => Promise<void>;
  beforeTrigger?: () => Promise<void>;
  /** Optional progress listener for UI/CLI readiness and live delivery updates. */
  onProgress?: (event: EventsConformanceProgressEvent) => void;
  /** @internal set by a host that counts the run itself. See `captureConformanceRun`. */
  __suppressTelemetry?: boolean;
}

const DEFAULT_CHECKS = EVENTS_CHECK_IDS.filter((id) => id !== "events-push-heartbeat");
const DEFAULT_CLEANUP_TIMEOUT_MS = 5_000;

function requiredMissing(
  descriptor: EventDescriptorWire,
  args: Record<string, unknown> | undefined
): string[] {
  const required = (descriptor.inputSchema as { required?: unknown } | undefined)?.required;
  if (!Array.isArray(required)) return [];
  return required.filter(
    (key): key is string => typeof key === "string" && (args === undefined || !(key in args))
  );
}

/** The ids of a run of the original checks. A rule check id belongs to the other set. */
function originalCheckIds(
  ids: readonly (EventsCheckId | EventsRuleCheckId)[] | undefined
): EventsCheckId[] | undefined {
  const isOriginal = (id: string): id is EventsCheckId =>
    EVENTS_CHECK_IDS.some((known) => known === id);
  const other = ids?.filter((id) => !isOriginal(id)) ?? [];
  if (other.length > 0) {
    throw new Error(
      `${other.join(", ")} ${other.length === 1 ? "is a rule check" : "are rule checks"}. ` +
        `Set ${CONFORMANCE_EVENTS_ENV}=1 to run the rule checks.`
    );
  }
  return ids?.filter(isOriginal);
}

export async function runEventsConformance(
  config: EventsConformanceConfig
): Promise<EventsConformanceResult> {
  if (!config.__suppressTelemetry) {
    void captureConformanceRun("sdk", { suite: "events", mode: "single" });
  }
  for (const given of [config, ...Object.values(config.checkInputs ?? {})]) {
    replayLimitSchema.optional().parse(given?.replayLimit);
  }
  for (const target of Object.values(config.targets ?? {})) {
    if (!target) continue;
    eventsModeTargetSchema.shape.waitForEventMs.parse(target.waitForEventMs);
    if (target.trigger) checkedDelay(target.trigger);
  }
  if (config.ruleChecks ?? conformanceEventsEnabled()) {
    return runEventsRuleConformance(config);
  }
  const started = Date.now();
  const requested = originalCheckIds(config.checkIds);
  const selected = new Set(requested ?? DEFAULT_CHECKS);
  const beta = config.profile === BETA_PROFILE_ID;
  const deliveryIdCheck: EventsCheckId = beta
    ? "events-webhook-message-id"
    : "events-webhook-id-equals-event-id";
  const otherDeliveryCheck: EventsCheckId = beta
    ? "events-webhook-id-equals-event-id"
    : "events-webhook-message-id";
  if (requested?.includes(otherDeliveryCheck)) {
    throw new Error(
      `Check ${otherDeliveryCheck} does not apply to ${config.profile}. Use ${deliveryIdCheck}.`
    );
  }
  selected.delete(otherDeliveryCheck);

  const results = new Map<EventsCheckId, EventsCheckResult>();
  const { manager, serverId, profile, receiver } = config;
  const deadline = createEventsDeadline(config);
  const { signal } = deadline;
  const startedIds = new Set<string>();
  const save = orderedCheckpoints(config.onCheckComplete);
  const profileDef = getEventsProfile(profile);
  const profileModes = new Set<DeliveryMode>(profileDef.deliveryModes.value);
  const overrides: EventsConformanceResult["overrides"] =
    receiver?.insecure ? ["insecure-local-receiver"] : [];
  const selectedTargets: Partial<Record<DeliveryMode, { eventName: string }>> = {};
  const triggerJournal: EventsConformanceTriggerJournalEntry[] = [];
  const deliveries: Partial<Record<DeliveryMode, EventsConformanceDeliveryEvidence>> = {};
  const cleanupTasks: Array<{ label: string; run: () => Promise<void> }> = [];
  const cleanupErrors: string[] = [];

  const record: WebhookProbeContext["record"] = (id, status, message, extras = {}) => {
    if (!selected.has(id) || signal.aborted) return;
    const strength = strengthFor(id, profile);
    const resolved =
      status === "violation" ? (strength === "MUST" ? "failed" : "warned") : status;
    results.set(id, {
      id,
      title: extras.title ?? TITLES[id],
      strength,
      status: resolved,
      message,
      ...(extras.skipReason ? { skipReason: extras.skipReason } : {}),
      ...(extras.details ? { details: extras.details } : {}),
      durationMs: extras.startedAt ? Date.now() - extras.startedAt : 0,
    });
  };

  const skipAll: WebhookProbeContext["skipAll"] = (ids, message, reason, details) => {
    for (const id of ids) {
      if (!results.has(id)) {
        record(id, "skipped", message, { skipReason: reason, ...(details ? { details } : {}) });
      }
    }
  };

  const hasAnySelected = (ids: readonly EventsCheckId[]) => ids.some((id) => selected.has(id));
  const webhookDeliveryChecks: EventsCheckId[] = EVENTS_WEBHOOK_DELIVERY_CHECK_IDS.filter(
    (id) => id !== otherDeliveryCheck
  );
  let protocolVersion: string | undefined;
  let httpCallbackAccepted = false;
  const byCheck: NonNullable<EventsConformanceResult["byCheck"]> = {};
  try {
    deadline.check();
    return await execute();
  } catch (error) {
    if (!signal.aborted) throw error;
    return interruptedEventsResult({
      partial: finish(true), checkIds: [...selected], target: serverId, profile,
      durationMs: Date.now() - started, timedOut: deadline.timedOut(), startedIds,
    });
  } finally {
    deadline.dispose();
  }

  async function execute() {
  if (config.checkInputs !== undefined) {
    if (config.targets || config.triggerEvent || config.eventArguments) {
      throw new Error("checkInputs cannot be combined with targets, eventArguments or triggerEvent");
    }
    const inputs = eventsCheckInputsSchema.parse(config.checkInputs);
    const plan = planEventsChecks([...selected], inputs);
    await scheduleEventsChecks(plan, ({ target }) => !!target?.trigger && target.trigger.kind !== "wait",
      async ({ id, mode, target }) => {
      deadline.check();
      startedIds.add(id);
      if (mode && !target) {
        record(id, "skipped", "Choose an event for this check.", {
          skipReason: "could-not-run", details: needsSetupDetails("eventsEvent"),
        });
        await deadline.run(() => save(finish(true)));
        return;
      }
      const part = await runEventsConformance({
        ...config, __suppressTelemetry: true, checkInputs: undefined, signal,
        remainingRunTimeoutMs: deadline.remainingMs(),
        onProgress: (event) => config.onProgress?.(
          "groupId" in event ? { ...event, groupId: id } : event
        ),
        checkIds: [id], targets: mode && target ? { [mode]: target } : undefined,
      });
      deadline.check();
      protocolVersion ??= part.protocolVersion;
      httpCallbackAccepted ||= Boolean(part.httpCallbackAccepted);
      cleanupErrors.push(...(part.cleanupErrors ?? []));
      const check = part.checks[0]!;
      if (mode && target) {
        const attempt = part.triggers?.[0];
        const trigger = attempt && { ...attempt, groupId: id };
        if (trigger) triggerJournal.push(trigger);
        const delivery = part.deliveries?.[mode];
        const evidence = { mode, eventName: target.eventName, ...(trigger && {trigger}), ...(delivery && {delivery}) };
        byCheck[id] = evidence;
        check.details = { ...check.details, ...evidence };
      }
      results.set(id, check);
      const https = "events-subscribe-rejects-http-callback";
      if (httpCallbackAccepted && results.has(https) && results.get(https)?.status !== "failed") {
        record(https, "violation", "the server accepted a local HTTP callback");
      }
      await deadline.run(() => save(finish(true)));
    }, deadline);
    return finish();
  }
  for (const id of selected) startedIds.add(id);
  const webhookCtx: WebhookProbeContext = {
    onHttpAccepted: () => { httpCallbackAccepted = true; },
    manager,
    serverId,
    beta,
    profileDef,
    deliveryIdCheck,
    webhookDeliveryChecks,
    selected,
    signal,
    record,
    skipAll,
    addCleanup: (label, run) => cleanupTasks.push({ label, run }),
    onProgress: config.onProgress,
  };

  const gradePollNullCursor = (listener: PreparedPollListener) => {
    record(
      "events-poll-null-cursor",
      listener.nullCursorEvents.length === 0 ? "passed" : "violation",
      listener.nullCursorEvents.length === 0
        ? "no history replayed for cursor:null"
        : `cursor:null replayed ${listener.nullCursorEvents.length} historical event(s)`,
      {
        startedAt: listener.startedAt,
        details: { mode: "poll", eventName: listener.descriptor.name },
      }
    );
  };


  let mainWebhookState: MainWebhookState | undefined;

  try {
    await deadline.run(async () => {
    run: {
    // ---- 1. Capability + discovery -------------------------------------------
    const support = await manager.ensureEventsSupport(serverId);
    deadline.check();
    protocolVersion = manager.getNegotiatedProtocolVersion(serverId);
    const declared = hasEventsProfileCapability(support, profile);
    const placement = profileDef.capabilityPlacement.value;
    record(
      "events-capability-declared",
      declared ? "passed" : "violation",
      declared
        ? `${placement} declared (${support.source})`
        : support.handshakeObserved
          ? `the handshake carried no ${placement}`
          : "the handshake was not observed",
      { title: `Server declares ${placement}` }
    );

    if (isChatgptProfileId(profile)) {
      const accepted = profileDef.protocolVersions.value;
      record(
        "chatgpt-readiness-protocol-version",
        protocolVersion !== undefined && accepted.includes(protocolVersion)
          ? "passed"
          : "violation",
        `negotiated ${protocolVersion ?? "unknown"}; ${profileDef.title} accepts ${accepted.join(", ")}`,
        {
          title:
            protocolVersion === undefined
              ? "The connection negotiated no protocol version"
              : `The connection negotiated ${protocolVersion}`,
        }
      );
      const transport = manager.getInitializationInfo(serverId)?.transport;
      const transports: readonly string[] = profileDef.transports.value;
      record(
        "chatgpt-readiness-transport",
        transport !== undefined && transports.includes(transport) ? "passed" : "violation",
        `connected over ${transport ?? "an unknown transport"}; ${profileDef.title} connects over ${transports.join(", ")}`,
        {
          title:
            transport === undefined
              ? "The connection's transport was not observed"
              : `The connection uses ${transport}`,
        }
      );
    } else {
      skipAll(
        [
          "chatgpt-readiness-protocol-version",
          "chatgpt-readiness-transport",
          "chatgpt-readiness-webhook-listed",
        ],
        "ChatGPT profile only",
        "not-applicable"
      );
    }

    if (!declared) {
      skipAll([...selected], "the server does not declare events", "not-applicable");
      break run;
    }
    if (signal?.aborted) {
      skipAll([...selected], "run cancelled", "could-not-run");
      break run;
    }

    const needsList =
      selected.has("events-list-shape") ||
      selected.has("chatgpt-readiness-webhook-listed") ||
      hasAnySelected(EVENTS_POLL_CHECK_IDS) ||
      hasAnySelected(EVENTS_WEBHOOK_CHECK_IDS) ||
      hasAnySelected(EVENTS_PUSH_CHECK_IDS);

    let descriptors: EventDescriptorWire[] = [];
    if (needsList) {
      const listStarted = Date.now();
      const listing = await readServerEventTypes(manager, serverId);
      descriptors = listing.events;
      if (listing.status === "listed") {
        const unknownModes = descriptors.flatMap((d) =>
          d.delivery.filter((mode) => !(EVENT_DELIVERY_MODES as readonly string[]).includes(mode))
        );
        record(
          "events-list-shape",
          beta && unknownModes.length > 0 ? "violation" : "passed",
          `${descriptors.length} event type(s)` +
            (unknownModes.length
              ? `; unrecognized delivery modes: ${unknownModes.join(", ")}`
              : ""),
          { startedAt: listStarted }
        );
      } else {
        record(
          "events-list-shape",
          "violation",
          listing.error instanceof Error ? listing.error.message : String(listing.error),
          { startedAt: listStarted }
        );
        skipAll(
          [...selected],
          "events/list failed; dependent checks could not run",
          "could-not-run"
        );
        break run;
      }

      if (signal?.aborted) {
        skipAll([...selected], "run cancelled", "could-not-run");
        break run;
      }

      if (isChatgptProfileId(profile)) {
        const webhookTypes = descriptors.filter((d) => d.delivery.includes("webhook"));
        record(
          "chatgpt-readiness-webhook-listed",
          webhookTypes.length > 0 ? "passed" : "violation",
          webhookTypes.length > 0
            ? `${webhookTypes.length} event type(s) list webhook`
            : "no event type lists webhook delivery, the only mode ChatGPT uses"
        );
      }
    }

    // ---- 2. Resolve per-mode targets -----------------------------------------
    const resolveModeTarget = (
      mode: DeliveryMode
    ):
      | { ok: true; target: DeliveryGroupTarget }
      | { ok: false; reason: "not-applicable" | "could-not-run"; message: string } => {
      if (!profileModes.has(mode)) {
        return {
          ok: false,
          reason: "not-applicable",
          message: `${profileDef.title} does not use ${mode} delivery`,
        };
      }
      const explicit = config.targets?.[mode];
      if (explicit) {
        const trimmedName = explicit.eventName.trim();
        const descriptor = trimmedName
          ? descriptors.find((d) => d.name === trimmedName)
          : resolveAutoEventForMode(
              descriptors,
              mode,
              explicit.arguments,
              config.eventArguments
            );
        if (!descriptor) {
          return trimmedName
            ? {
                ok: false,
                reason: "could-not-run",
                message: `selected event "${trimmedName}" is not in the server's catalog`,
              }
            : {
                ok: false,
                reason: "not-applicable",
                message: `no event type offers ${mode}`,
              };
        }
        if (!descriptor.delivery.includes(mode)) {
          return {
            ok: false,
            reason: "not-applicable",
            message: `event "${descriptor.name}" does not offer ${mode} delivery`,
          };
        }
        const args = explicit.arguments ?? config.eventArguments?.[descriptor.name] ?? {};
        const missing = requiredMissing(descriptor, args);
        if (missing.length > 0) {
          return {
            ok: false,
            reason: "could-not-run",
            message: `supply arguments for "${descriptor.name}" (required: ${missing.join(", ")})`,
          };
        }
        const trigger: ResolvedConformanceTrigger | undefined =
          explicit.trigger ??
          (config.triggerEvent ? { kind: "callback", fn: config.triggerEvent } : undefined);
        return {
          ok: true,
          target: {
            mode,
            descriptor,
            arguments: args,
            trigger,

          },
        };
      }
      const usable = descriptors.find(
        (d) =>
          d.delivery.includes(mode) &&
          requiredMissing(d, config.eventArguments?.[d.name]).length === 0
      );
      if (!usable) {
        const candidate = descriptors.find((d) => d.delivery.includes(mode));
        if (!candidate) {
          return { ok: false, reason: "not-applicable", message: `no event type offers ${mode}` };
        }
        return {
          ok: false,
          reason: "could-not-run",
          message: `supply eventArguments for "${candidate.name}" (required: ${requiredMissing(
            candidate,
            config.eventArguments?.[candidate.name]
          ).join(", ")})`,
        };
      }
      return {
        ok: true,
        target: { mode, descriptor: usable, arguments: config.eventArguments?.[usable.name] ?? {} },
      };
    };

    const pollResolved = hasAnySelected(EVENTS_POLL_CHECK_IDS)
      ? resolveModeTarget("poll")
      : undefined;
    const webhookResolved = hasAnySelected(EVENTS_WEBHOOK_CHECK_IDS)
      ? resolveModeTarget("webhook")
      : undefined;
    const pushResolved = hasAnySelected(EVENTS_PUSH_CHECK_IDS)
      ? resolveModeTarget("push")
      : undefined;

    if (pollResolved && !pollResolved.ok) {
      skipAll(EVENTS_POLL_CHECK_IDS, pollResolved.message, pollResolved.reason);
    }
    if (webhookResolved && !webhookResolved.ok) {
      skipAll(EVENTS_WEBHOOK_CHECK_IDS, webhookResolved.message, webhookResolved.reason);
    }
    if (pushResolved && !pushResolved.ok) {
      skipAll(EVENTS_PUSH_CHECK_IDS, pushResolved.message, pushResolved.reason);
    }

    const pollTarget = pollResolved?.ok ? pollResolved.target : undefined;
    const webhookTarget = webhookResolved?.ok ? webhookResolved.target : undefined;
    const pushTarget = pushResolved?.ok ? pushResolved.target : undefined;

    if (pollTarget) selectedTargets.poll = { eventName: pollTarget.descriptor.name };
    if (webhookTarget) selectedTargets.webhook = { eventName: webhookTarget.descriptor.name };
    if (pushTarget) selectedTargets.push = { eventName: pushTarget.descriptor.name };

    if (config.triggerEvent && !config.targets?.webhook && !config.targets?.poll && !config.targets?.push) {
      const legacyTrigger: ResolvedConformanceTrigger = {
        kind: "callback",
        fn: config.triggerEvent,
      };
      const anchor = webhookTarget ?? pollTarget ?? pushTarget;
      const anchorKey = anchor
        ? canonicalJson({ name: anchor.descriptor.name, args: anchor.arguments })
        : undefined;
      for (const t of [webhookTarget, pollTarget, pushTarget]) {
        if (!t || t.trigger) continue;
        if (canonicalJson({ name: t.descriptor.name, args: t.arguments }) === anchorKey) {
          t.trigger = legacyTrigger;
        }
      }
    }

    // ---- 3. Webhook setup & static probes ------------------------------------
    if (webhookTarget) {
      mainWebhookState = await runWebhookSetupAndStaticProbes(
        webhookCtx,
        webhookTarget,
        receiver
      );
    }

    if (signal?.aborted) {
      skipAll([...selected], "run cancelled", "could-not-run");
      break run;
    }

    // ---- 4. Shared-trigger delivery phase ------------------------------------
    const { pollNullCursorGraded } = await runDeliveryGroups({
      manager,
      serverId,
      receiver,
      mainWebhookState,
      pollTarget,
      pushTarget,
      webhookCtx,
      selected,
      webhookDeliveryChecks,
      remainingMs: deadline.remainingMs,
      cleanupTimeoutMs: config.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS,
      signal,
      beforeTrigger: config.beforeTrigger,
      triggerFetch: config.triggerFetch,
      onProgress: config.onProgress,
      triggerJournal,
      deliveries,
      cleanupErrors,
      gradePollNullCursor,
      record,
      skipAll,
    });

    if (signal?.aborted) {
      skipAll([...selected], "run cancelled", "could-not-run");
      break run;
    }

    // ---- 5. Standalone poll null-cursor check --------------------------------
    if (
      pollTarget &&
      selected.has("events-poll-null-cursor") &&
      !pollNullCursorGraded &&
      !signal?.aborted
    ) {
      const startedAt = Date.now();
      try {
        const listener = await preparePollListener(
          manager,
          serverId,
          pollTarget.descriptor,
          pollTarget.arguments
        );
        gradePollNullCursor(listener);
      } catch (error) {
        record(
          "events-poll-null-cursor",
          "violation",
          error instanceof Error ? error.message : String(error),
          { startedAt, details: { mode: "poll", eventName: pollTarget.descriptor.name } }
        );
      }
    }

    // ---- 6. Webhook post-delivery & security probes --------------------------
    if (mainWebhookState && !signal?.aborted && selected.has("events-unsubscribe-twice")) {
      try {
        const firstOutcome = await manager.unsubscribeServerEvents(serverId, {
          name: mainWebhookState.target.descriptor.name,
          arguments: mainWebhookState.target.arguments,
          delivery: { url: mainWebhookState.callbackUrl },
        });
        const secondOutcome = await manager.unsubscribeServerEvents(serverId, {
          name: mainWebhookState.target.descriptor.name,
          arguments: mainWebhookState.target.arguments,
          delivery: { url: mainWebhookState.callbackUrl },
        });
        mainWebhookState.unsubscribed = true;
        record(
          "events-unsubscribe-twice",
          "passed",
          `first ${firstOutcome}, second ${secondOutcome}`
        );
      } catch (error) {
        record(
          "events-unsubscribe-twice",
          "violation",
          `unsubscribe failed: ${(error as Error).message}`
        );
      }
    }

    if (webhookTarget && receiver && (!receiver.insecure || mainWebhookState) && !signal?.aborted) {
      await runWebhookSecurityProbes(webhookCtx, webhookTarget, receiver);
    }

    // ---- 7. Optional push heartbeat check ------------------------------------
    if (pushTarget && selected.has("events-push-heartbeat") && !signal?.aborted) {
      await runPushHeartbeatCheck({
        manager,
        serverId,
        descriptor: pushTarget.descriptor,
        args: pushTarget.arguments,
        waitMs: config.pushHeartbeatWaitMs ?? 65_000,
        title: TITLES["events-push-heartbeat"],
        signal,
        record,
        setResult: (res) => results.set("events-push-heartbeat", res),
      });
    }

    if (signal?.aborted) {
      skipAll([...selected], "run cancelled", "could-not-run");
    }
    }
    });
  } finally {
    const errs = await runBoundedCleanup(
      cleanupTasks,
      config.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS
    );
    cleanupErrors.push(...errs);
  }

  return finish();
  }

  function finish(checkpoint = false): EventsConformanceResult {
    // Unfinished checks are still waiting, so they have no verdict to save.
    const checks = EVENTS_CHECK_IDS.filter(
      (id) => selected.has(id) && (!checkpoint || results.has(id))
    ).map(
      (id) =>
        results.get(id) ?? {
          id,
          title: TITLES[id],
          strength: strengthFor(id, profile),
          status: "skipped" as const,
          skipReason: "could-not-run" as const,
          message: "not reached",
          durationMs: 0,
        }
    );
    const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
    for (const check of checks) summary[check.status] += 1;
    const { outcome } = checks.every((check) => check.status === "skipped")
      ? { outcome: "incomplete" as const }
      : decideConformanceOutcome(
      checks.map((check) => ({
        ...check,
        status: check.status === "warned" ? "passed" : check.status,
      }))
    );
    return {
      profile,
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
      outcome,
      passed: outcome === "passed",
      overrides,
      ...(config.checkInputs !== undefined ? {byCheck: { ...byCheck }} : {}),
      ...(httpCallbackAccepted ? {httpCallbackAccepted} : {}),
      checks,
      summary,
      target: serverId,
      durationMs: Date.now() - started,
      ...(Object.keys(selectedTargets).length > 0 ? { selectedTargets } : {}),
      ...(triggerJournal.length > 0 ? { triggers: triggerJournal.map(entry => ({...entry})) } : {}),
      ...(Object.keys(deliveries).length > 0 ? { deliveries: {...deliveries} } : {}),
      ...(cleanupErrors.length > 0 ? { cleanupErrors: [...cleanupErrors] } : {}),
      ...(signal?.aborted ? { cancelled: true } : {}),
    };
  }
}
