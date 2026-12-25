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
import type { EventsCheckResult, EventsConformanceResult } from "./types.js";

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
    const input =
      config.checkInputs?.[check.id] ??
      (check.mode ? config.targets?.[check.mode] : undefined);
    const offering = catalog.eventTypes.filter(
      (type) => check.mode === undefined || type.delivery.includes(check.mode)
    );
    const chosen = input
      ? offering.find((type) => type.name === input.eventName.trim())
      : (offering.find(needsNoArguments) ?? offering[0]);
    const setup: RuleSetup = {
      ...base,
      list: catalog.list,
      modeOffered: chosen !== undefined,
    };
    let grade = signal.aborted
      ? ({ verdict: "could-not-run", message: "run cancelled" } as const)
      : gateRuleSetup(setup);
    if (!grade && check.needsReceiver && !config.receiver) {
      grade = {
        verdict: "could-not-run",
        message: "this check needs a webhook receiver, and the run has none",
      };
    }
    if (!grade && chosen) {
      const cleanups: Array<{ label: string; run: () => Promise<void> }> = [];
      const ctx: RuleContext = {
        target: {
          name: chosen.name,
          arguments:
            input?.arguments ?? config.eventArguments?.[chosen.name] ?? {},
        },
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
        trigger: async () => {
          const trigger = input?.trigger;
          if (trigger?.kind !== "tool") return;
          await config.beforeTrigger?.();
          await manager.executeTool(
            serverId,
            trigger.toolName,
            trigger.arguments ?? {}
          );
        },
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
