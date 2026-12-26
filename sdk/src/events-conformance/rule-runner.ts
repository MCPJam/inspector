/**
 * Runs the rule checks (`rule-checks.ts`) and reports them in the result shape
 * of the original runner, so the CLI, the Inspector and saved runs read both
 * sets the same way.
 *
 * A verdict maps onto that shape like this: `passed` and `failed` as they are,
 * `not-applicable` and `could-not-run` as a skipped check with that skip
 * reason. The Inspector and the CLI show `could-not-run` as a warning.
 */
import { decideConformanceOutcome } from "../conformance-outcome.js";
import type { DeliveryMode } from "../events/profiles.js";
import { runBoundedCleanup, sleepWithSignal } from "./delivery-watchers.js";
import { CONFORMANCE_EVENTS_ENV } from "./flag.js";
import { EVENTS_RULE_CHECKS } from "./rule-checks.js";
import { openRuleStream, requestRule } from "./rules/context.js";
import { gateRuleSetup } from "./rules/setup.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
  type RuleEventType,
  type RuleGrade,
  type RuleListOutcome,
  type RuleSetup,
} from "./rules/types.js";
import type { EventsConformanceConfig } from "./runner.js";
import {
  executeConformanceTrigger,
  planTriggerGroups,
  type ResolvedConformanceTrigger,
} from "./triggers.js";
import type {
  EventsCheckResult,
  EventsConformanceModeTarget,
  EventsConformanceResult,
  EventsConformanceTriggerJournalEntry,
} from "./types.js";

const DEFAULT_EVENT_WAIT_MS = 5_000;
const DEFAULT_CLEANUP_TIMEOUT_MS = 5_000;
/** `events/list` is read page by page; a server that never ends it stops here. */
const MAX_LIST_PAGES = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectChecks(
  config: EventsConformanceConfig,
  registered: readonly EventsRuleCheck[]
): EventsRuleCheck[] {
  const known = registered.map((check) => check.id);
  const asked: readonly string[] | undefined = config.checkIds;
  const unknown = (asked ?? []).filter((id) => !known.some((k) => k === id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown rule check id${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ` +
        `Only the rule checks run while ${CONFORMANCE_EVENTS_ENV} is on. ` +
        (known.length > 0 ? `Known: ${known.join(", ")}.` : "None exist yet.")
    );
  }
  return registered.filter((check) => asked?.includes(check.id) ?? true);
}

/** Every event type `events/list` offers, or how the listing failed. */
async function readCatalog(
  config: EventsConformanceConfig,
  signal: AbortSignal
): Promise<{ list: RuleListOutcome; eventTypes: RuleEventType[] }> {
  const eventTypes: RuleEventType[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const reply = await requestRule(
      config.manager,
      config.serverId,
      "events/list",
      cursor === undefined ? {} : { cursor },
      signal
    );
    if (!reply.ok)
      return { list: { kind: "error", code: reply.code }, eventTypes };
    const events = Array.isArray(reply.result.events)
      ? reply.result.events
      : [];
    for (const descriptor of events) {
      if (!isRecord(descriptor) || typeof descriptor.name !== "string")
        continue;
      const delivery = Array.isArray(descriptor.delivery)
        ? descriptor.delivery.filter((mode) => typeof mode === "string")
        : [];
      eventTypes.push({ name: descriptor.name, delivery, descriptor });
    }
    if (typeof reply.result.nextCursor !== "string") break;
    cursor = reply.result.nextCursor;
  }
  return { list: { kind: "ok" }, eventTypes };
}

/** An event type with no required argument is the one a check can use unasked. */
function needsNoArguments(type: RuleEventType): boolean {
  const schema = type.descriptor.inputSchema;
  const required = isRecord(schema) ? schema.required : undefined;
  return !Array.isArray(required) || required.length === 0;
}

/** The event, arguments and trigger the run names for this check, if any. */
function inputFor(
  config: EventsConformanceConfig,
  check: EventsRuleCheck
): EventsConformanceModeTarget | undefined {
  const own = config.checkInputs?.[check.id];
  if (own) return own;
  return check.modes
    .map((mode) => config.targets?.[mode])
    .find((target) => target !== undefined);
}

/**
 * The event type a check probes: the one the run names, or else the one that
 * offers the most of the modes the check can use here. A type with no required argument wins
 * a tie, because the run did not say what to pass.
 */
function chooseEventType(
  offering: readonly RuleEventType[],
  modes: readonly DeliveryMode[],
  named: string | undefined
): RuleEventType | undefined {
  if (named) return offering.find((type) => type.name === named);
  const score = (type: RuleEventType) =>
    (needsNoArguments(type) ? 10 : 0) +
    modes.filter((mode) => type.delivery.includes(mode)).length;
  return [...offering].sort((a, b) => score(b) - score(a))[0];
}

/** Fire one trigger and note it in the run's journal. */
async function fireTrigger(
  config: EventsConformanceConfig,
  check: EventsRuleCheck,
  target: RuleContext["target"],
  trigger: ResolvedConformanceTrigger | undefined,
  journal: EventsConformanceTriggerJournalEntry[]
): Promise<void> {
  const [group] = planTriggerGroups([
    {
      mode: check.modes[0] ?? "push",
      eventName: target.name,
      arguments: target.arguments,
      ...(trigger ? { trigger } : {}),
    },
  ]);
  if (!group || group.trigger.kind === "wait") return;
  const entry: EventsConformanceTriggerJournalEntry = {
    groupId: `${check.id}_${journal.length + 1}`,
    modes: [...check.modes],
    eventName: group.eventName,
    triggerKind: group.trigger.kind,
    label: group.label,
    status: "pending",
  };
  journal.push(entry);
  await executeConformanceTrigger({
    group,
    entry,
    manager: config.manager,
    serverId: config.serverId,
    ...(config.beforeTrigger ? { beforeTrigger: config.beforeTrigger } : {}),
    ...(config.triggerFetch ? { triggerFetch: config.triggerFetch } : {}),
    ...(config.signal ? { signal: config.signal } : {}),
  });
}

function toResult(
  check: EventsRuleCheck,
  grade: RuleGrade,
  startedAt: number
): EventsCheckResult {
  return {
    id: check.id,
    title: check.title,
    strength: "MUST",
    ...(grade.verdict === "not-applicable" || grade.verdict === "could-not-run"
      ? { status: "skipped", skipReason: grade.verdict }
      : { status: grade.verdict }),
    message: grade.message,
    details: { specLines: check.specLines },
    durationMs: Date.now() - startedAt,
  };
}

export async function runEventsRuleConformance(
  config: EventsConformanceConfig,
  /** The checks a run may select. Tests pass their own. */
  registered: readonly EventsRuleCheck[] = EVENTS_RULE_CHECKS
): Promise<EventsConformanceResult> {
  const started = Date.now();
  const selected = selectChecks(config, registered);
  const { manager, serverId } = config;
  const signal = config.signal ?? new AbortController().signal;
  const checks: EventsCheckResult[] = [];
  const cleanupErrors: string[] = [];
  const triggers: EventsConformanceTriggerJournalEntry[] = [];
  let protocolVersion: string | undefined;

  const finish = (): EventsConformanceResult => {
    const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
    for (const check of checks) summary[check.status] += 1;
    const { outcome } = decideConformanceOutcome(
      checks.map((check) => ({
        ...check,
        status: check.status === "warned" ? "passed" : check.status,
      }))
    );
    return {
      profile: config.profile,
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
      outcome,
      passed: outcome === "passed",
      overrides: config.receiver?.insecure ? ["insecure-local-receiver"] : [],
      checks: [...checks],
      summary,
      target: serverId,
      durationMs: Date.now() - started,
      ...(triggers.length > 0 ? { triggers: [...triggers] } : {}),
      ...(cleanupErrors.length > 0 ? { cleanupErrors } : {}),
      ...(signal.aborted ? { cancelled: true } : {}),
    };
  };
  if (selected.length === 0) return finish();

  const support = await manager.ensureEventsSupport(serverId);
  protocolVersion = manager.getNegotiatedProtocolVersion(serverId);
  const base = {
    protocolVersion: protocolVersion ?? null,
    declared: support.beta === true,
  };
  // A server that did not declare Events is never sent `events/*`.
  const catalog =
    gateRuleSetup({ ...base, list: { kind: "ok" }, modeOffered: true }) ===
    undefined
      ? await readCatalog(config, signal)
      : { list: { kind: "not-called" } as const, eventTypes: [] };

  for (const check of selected) {
    const startedAt = Date.now();
    const input = inputFor(config, check);
    const named = input?.eventName.trim();
    const offering = catalog.eventTypes.filter((type) =>
      check.modes.some((mode) => type.delivery.includes(mode))
    );
    const usable = check.modes.filter(
      (mode) => config.deliveryModes?.includes(mode) ?? true
    );
    const chosen = chooseEventType(
      offering.filter((type) =>
        usable.some((mode) => type.delivery.includes(mode))
      ),
      usable,
      named
    );
    const setup: RuleSetup = {
      ...base,
      list: catalog.list,
      modeOffered: offering.length > 0,
    };
    let grade = signal.aborted
      ? ({ verdict: "could-not-run", message: "run cancelled" } as const)
      : gateRuleSetup(setup);
    if (!grade && !chosen) {
      grade = {
        verdict: "could-not-run",
        message:
          named && usable.length > 0
            ? `events/list has no ${named} event that offers ${usable.join(" or ")}`
            : `the server offers no event type this run can subscribe to: it supports only ${config.deliveryModes?.join(" and ")} delivery`,
      };
    }
    if (!grade && check.needsReceiver && !config.receiver) {
      grade = {
        verdict: "could-not-run",
        message: "this check needs a webhook receiver, and the run has none",
      };
    }
    if (!grade && chosen) {
      const cleanups: Array<{ label: string; run: () => Promise<void> }> = [];
      const target = {
        name: chosen.name,
        arguments:
          input?.arguments ?? config.eventArguments?.[chosen.name] ?? {},
      };
      const trigger =
        input?.trigger ??
        (config.triggerEvent
          ? { kind: "callback" as const, fn: config.triggerEvent }
          : undefined);
      const ctx: RuleContext = {
        target,
        modes: usable.filter((mode) => chosen.delivery.includes(mode)),
        eventTypes: catalog.eventTypes,
        ...(input ? { input } : {}),
        ...(config.receiver ? { receiver: config.receiver } : {}),
        eventWaitMs:
          input?.waitForEventMs ??
          config.waitForEventMs ??
          DEFAULT_EVENT_WAIT_MS,
        signal,
        request: (method, params) =>
          requestRule(manager, serverId, method, params, signal),
        openStream: (params) => {
          const stream = openRuleStream(manager, serverId, params, signal);
          cleanups.push({ label: `${check.id} stream`, run: stream.close });
          return stream;
        },
        trigger: () => fireTrigger(config, check, target, trigger, triggers),
        sleep: async (ms) => {
          await sleepWithSignal(ms, signal);
        },
        addCleanup: (run) => cleanups.push({ label: check.id, run }),
      };
      try {
        grade = check.grade(await check.observe(ctx));
      } catch (error) {
        grade = {
          verdict: "could-not-run",
          message:
            error instanceof RuleCouldNotRun
              ? error.message
              : `the check stopped early: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      cleanupErrors.push(
        ...(await runBoundedCleanup(
          cleanups.reverse(),
          config.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS
        ))
      );
    }
    if (grade) checks.push(toResult(check, grade, startedAt));
    await config.onCheckComplete?.(finish());
  }
  return finish();
}
