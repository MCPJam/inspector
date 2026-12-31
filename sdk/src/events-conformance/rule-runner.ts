/**
 * Runs the rule checks (`rule-checks.ts`) and reports them in the result shape
 * of the original runner, so the CLI, the Inspector and saved runs read both
 * sets the same way.
 *
 * A verdict maps onto that shape like this: `passed` and `failed` as they are,
 * `not-applicable` and `could-not-run` as a skipped check with that skip
 * reason. The Inspector and the CLI show `could-not-run` as a warning, unless
 * the run's own setup is why: no login, no webhook receiver, one whose
 * `http://` URL the server refuses, a required event argument the run does not
 * name, or an off-limits request that no caller could make. The `details` then
 * name what is missing, and the check is a skip that costs no points.
 */
import { needsSetupDetails } from "../conformance-input.js";
import {
  decideConformanceOutcome,
  onlyNeedsInput,
} from "../conformance-outcome.js";
import { badToolArgsMessage, checkToolArgs } from "../conformance-tool-args.js";
import type { DeliveryMode } from "../events/profiles.js";
import { redactWebhookSecretsInText } from "../mcp-client-manager/rpc-log-redaction.js";
import { createEventsCleanup } from "./cleanup.js";
import { sleepWithSignal } from "./delivery-watchers.js";
import {
  CONFORMANCE_EVENTS_ENV,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV,
  conformanceEventsPushAndShouldsEnabled,
} from "./flag.js";
import { EVENTS_RULE_CHECKS, eventsRuleChecks } from "./rule-checks.js";
import {
  argumentsGap,
  loginGap,
  openRuleStream,
  receiverGap,
  requestRule,
  withoutLogin,
} from "./rules/context.js";
import {
  MAX_LIST_PAGES,
  needsNoArguments,
  readEventTypes,
} from "./rules/reading.js";
import { gateRuleSetup } from "./rules/setup.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
  type RuleEventType,
  type RuleGrade,
  type RuleListOutcome,
  type RuleRefusal,
  type RuleReply,
  type RuleSetup,
  type RuleStream,
  type RuleTarget,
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

import { createEventsDeadline, type EventsDeadline } from "./deadline.js";
import { interruptedEventsResult } from "./interrupted.js";
import { orderedCheckpoints, scheduleEventsChecks } from "./schedule.js";

const DEFAULT_CLEANUP_TIMEOUT_MS = 5_000;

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
        `Known: ${known.join(", ")}.`
    );
  }
  const usable = eventsRuleChecks(
    config.pushAndShoulds ?? conformanceEventsPushAndShouldsEnabled(),
    registered
  );
  const held = registered
    .filter((check) => asked?.includes(check.id) && !usable.includes(check))
    .map((check) => check.id);
  if (held.length > 0) {
    throw new Error(
      `${held.join(", ")} ${held.length === 1 ? "is" : "are"} off by default. ` +
        `Set ${CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV}=1 to run the push-only and SHOULD checks.`
    );
  }
  return usable.filter((check) => asked?.includes(check.id) ?? true);
}

/** `details` that name what the run's setup lacks. */
type SetupGap = Record<string, unknown> | undefined;

interface RuleCatalog {
  list: RuleListOutcome;
  eventTypes: RuleEventType[];
  /** The list went on past {@link MAX_LIST_PAGES}. */
  unfinished?: boolean;
  /** Set when the listing failed for want of a login. */
  setupGap?: SetupGap;
}

/** Every event type `events/list` offers, or how the listing failed. */
async function readCatalog(
  config: EventsConformanceConfig,
  deadline: EventsDeadline
): Promise<RuleCatalog> {
  const { manager, serverId } = config;
  const { eventTypes, refused, unfinished } = await readEventTypes((params) =>
    requestRule(
      manager,
      serverId,
      "events/list",
      params,
      deadline.signal,
      deadline.remainingMs()
    )
  );
  return refused
    ? {
        list: { kind: "error", code: refused.code },
        eventTypes,
        setupGap: loginGap(manager, serverId, [refused]),
      }
    : { list: { kind: "ok" }, eventTypes, unfinished };
}

/** The event, arguments and trigger the run names for this check, if any. */
function inputFor(
  config: EventsConformanceConfig,
  check: EventsRuleCheck
): EventsConformanceModeTarget | undefined {
  const own = config.checkInputs?.[check.id];
  if (own && !check.namesOffLimits) return own;
  return check.modes
    .map((mode) => config.targets?.[mode])
    .find((target) => target !== undefined);
}

/** What the run says this caller may not use, for a check that asks for it. */
function offLimitsFor(
  config: EventsConformanceConfig,
  check: EventsRuleCheck
): RuleTarget | undefined {
  if (!check.namesOffLimits) return undefined;
  const own = config.checkInputs?.[check.id];
  const name = own?.eventName.trim();
  return name ? { name, arguments: own?.arguments ?? {} } : undefined;
}

/**
 * Why the server would refuse the off-limits request to any caller, so that a
 * refusal says nothing about permissions: the event type does not offer the
 * delivery mode (`Unsupported`), or the arguments break its `inputSchema`
 * (`InvalidParams`). An event that is not listed is no reason, because the
 * server may hide what this caller may not use.
 */
function offLimitsProblem(
  check: EventsRuleCheck,
  { name, arguments: args }: RuleTarget,
  eventTypes: readonly RuleEventType[]
): string | undefined {
  const type = eventTypes.find((listed) => listed.name === name);
  if (!type) return undefined;
  if (!check.modes.some((mode) => type.delivery.includes(mode))) {
    return `"${name}" has no ${check.modes.join(" or ")} delivery, so this check could not run. Choose another event in setup, then run again.`;
  }
  const verdict = checkToolArgs(type.descriptor.inputSchema, args);
  return verdict.verdict === "invalid"
    ? badToolArgsMessage(name, verdict.message)
    : undefined;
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
  deadline: EventsDeadline,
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
  const publish = () =>
    config.onTriggerUpdate?.(journal.map((item) => ({ ...item })));
  journal.push(entry);
  publish();
  await executeConformanceTrigger({
    group,
    entry,
    onStarted: publish,
    manager: config.manager,
    serverId: config.serverId,
    ...(config.beforeTrigger ? { beforeTrigger: config.beforeTrigger } : {}),
    ...(config.triggerFetch ? { triggerFetch: config.triggerFetch } : {}),
    signal: deadline.signal,
    remainingMs: deadline.remainingMs,
  });
  publish();
}

function toResult(
  check: EventsRuleCheck,
  grade: RuleGrade,
  startedAt: number,
  setupGap: SetupGap
): EventsCheckResult {
  const { strength = "MUST" } = check;
  const broken = strength === "SHOULD" ? "warned" : "failed";
  return {
    id: check.id,
    title: check.title,
    strength,
    ...(grade.verdict === "not-applicable" || grade.verdict === "could-not-run"
      ? { status: "skipped", skipReason: grade.verdict }
      : { status: grade.verdict === "failed" ? broken : "passed" }),
    // Some quote the server, which knows the secret of its subscriptions.
    message: redactWebhookSecretsInText(grade.message),
    details: {
      specLines: check.specLines,
      ...(grade.verdict === "could-not-run" ? setupGap : {}),
    },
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
  const deadline = createEventsDeadline(config);
  const { signal } = deadline;
  const startedIds = new Set<string>();
  let unsafeToSubscribe = false;
  const owners = new Map<string, string>();
  const results = new Map<string, EventsCheckResult>();
  const save = orderedCheckpoints(config.onCheckComplete, deadline);
  const cleanupErrors: string[] = [];
  const triggers: EventsConformanceTriggerJournalEntry[] = [];
  let protocolVersion: string | undefined;

  const finish = (): EventsConformanceResult => {
    const checks = selected.flatMap(({ id }) => results.get(id) ?? []);
    const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
    for (const check of checks) summary[check.status] += 1;
    // Checks that do not apply must not turn "needs input" into a pass.
    const outcome = onlyNeedsInput(checks)
      ? "incomplete"
      : decideConformanceOutcome(
          checks.map((check) => ({
            ...check,
            status: check.status === "warned" ? "passed" : check.status,
          }))
        ).outcome;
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
      ...(triggers.length > 0
        ? { triggers: triggers.map((entry) => ({ ...entry })) }
        : {}),
      ...(cleanupErrors.length > 0
        ? { cleanupErrors: [...cleanupErrors] }
        : {}),
      ...(signal.aborted ? { cancelled: true } : {}),
    };
  };
  try {
    if (selected.length > 0) await run();
    deadline.check();
    return finish();
  } catch (error) {
    if (!signal.aborted) {
      // A failed checkpoint must also stop checks running in parallel.
      deadline.stop(error);
      throw error;
    }
    return interruptedEventsResult({
      partial: finish(),
      checkIds: selected.map((check) => check.id),
      startedIds,
      target: serverId,
      profile: config.profile,
      durationMs: Date.now() - started,
      timedOut: deadline.timedOut(),
    });
  } finally {
    deadline.dispose();
  }

  async function run() {
    const support = await deadline.run(() =>
      manager.ensureEventsSupport(serverId)
    );
    protocolVersion = manager.getNegotiatedProtocolVersion(serverId);
    const base = {
      protocolVersion: protocolVersion ?? null,
      declared: support.beta === true,
    };
    // A server that did not declare Events is never sent `events/*`.
    const catalog: RuleCatalog =
      gateRuleSetup({ ...base, list: { kind: "ok" }, modeOffered: true }) ===
      undefined
        ? await deadline.run(() => readCatalog(config, deadline))
        : { list: { kind: "not-called" }, eventTypes: [] };

    await scheduleEventsChecks(
      selected,
      (check) => {
        const trigger = inputFor(config, check)?.trigger;
        return (
          !!check.usesTrigger &&
          (trigger ? trigger.kind !== "wait" : !!config.triggerEvent)
        );
      },
      (check) => perform(check, base, catalog),
      deadline
    );
  }

  async function perform(
    check: EventsRuleCheck,
    base: Pick<RuleSetup, "protocolVersion" | "declared">,
    catalog: RuleCatalog
  ) {
    deadline.check();
    if (unsafeToSubscribe) {
      results.set(
        check.id,
        toResult(
          check,
          {
            verdict: "could-not-run",
            message: "Previous subscription cleanup failed",
          },
          Date.now(),
          undefined
        )
      );
      await save(finish());
      return;
    }
    startedIds.add(check.id);
    config.onCheckStart?.(check.id);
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
      // Pages that were not read may still offer one.
      modeOffered: offering.length > 0 || catalog.unfinished === true,
    };
    let grade = signal.aborted
      ? ({ verdict: "could-not-run", message: "run cancelled" } as const)
      : gateRuleSetup(setup);
    let setupGap = signal.aborted ? undefined : catalog.setupGap;
    if (!grade && !chosen) {
      const where = catalog.unfinished
        ? ` in its first ${MAX_LIST_PAGES} pages`
        : "";
      grade = {
        verdict: "could-not-run",
        message:
          named && usable.length > 0
            ? `events/list has no ${named} event that offers ${usable.join(" or ")}${where}`
            : offering.length === 0
              ? `events/list has no event type that this check can use${where}`
              : `the server offers no event type this run can subscribe to: it supports only ${config.deliveryModes?.join(" and ")} delivery`,
      };
    }
    if (!grade && check.needsReceiver && !config.receiver) {
      grade = {
        verdict: "could-not-run",
        message: "this check needs a webhook receiver, and the run has none",
      };
      setupGap = needsSetupDetails("eventsWebhookReceiver");
    }
    const offLimits = offLimitsFor(config, check);
    const problem =
      offLimits && offLimitsProblem(check, offLimits, catalog.eventTypes);
    if (!grade && problem) {
      grade = { verdict: "could-not-run", message: problem };
      setupGap = needsSetupDetails("eventsEvent", problem);
    }
    if (!grade && chosen) {
      const refusals: RuleRefusal[] = [];
      const subscribes: RuleReply[] = [];
      const streams: RuleStream[] = [];
      /** `request`, with a note of how each `events/subscribe` was answered. */
      const noted =
        (request: RuleContext["request"]): RuleContext["request"] =>
        async (method, params, requestSignal) => {
          const reply = await request(method, params, requestSignal);
          if (method === "events/subscribe") subscribes.push(reply);
          return reply;
        };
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
      const replayLimit = input?.replayLimit ?? config.replayLimit;
      const cleanupMs = config.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS;
      const cleanup = createEventsCleanup(cleanupMs);
      const ctx: RuleContext = {
        target,
        modes: usable.filter((mode) => chosen.delivery.includes(mode)),
        eventTypes: catalog.eventTypes,
        ...(input ? { input } : {}),
        ...(offLimits ? { offLimits } : {}),
        ...(config.receiver ? { receiver: config.receiver } : {}),
        ...(replayLimit !== undefined ? { replayLimit } : {}),
        canTrigger: trigger !== undefined && trigger.kind !== "wait",
        get eventWaitMs() {
          return deadline.remainingMs();
        },
        claimEvent(id) {
          const key = JSON.stringify([target.name, id]);
          if (!owners.has(key)) owners.set(key, check.id);
          return owners.get(key) === check.id;
        },
        signal,
        request: noted(async (method, params, requestSignal) => {
          const teardown =
            method === "events/unsubscribe" && cleanup.closing
              ? AbortSignal.timeout(cleanupMs)
              : undefined;
          if (!teardown) deadline.check();
          const reply = await requestRule(
            manager,
            serverId,
            method,
            params,
            teardown ?? requestSignal ?? signal,
            teardown ? cleanupMs : deadline.remainingMs()
          );
          if (!reply.ok) refusals.push(reply);
          return reply;
        }),
        withoutLogin: (use) =>
          withoutLogin(manager, serverId, signal, (request) =>
            use(noted(request))
          ),
        openStream: (params) => {
          deadline.check();
          const stream = openRuleStream(
            manager,
            serverId,
            params,
            signal,
            deadline.remainingMs()
          );
          streams.push(stream);
          cleanup.add(`${check.id} stream`, stream.close);
          return stream;
        },
        trigger: () => {
          deadline.check();
          return fireTrigger(
            config,
            check,
            target,
            trigger,
            deadline,
            triggers
          );
        },
        sleep: async (ms) => {
          await sleepWithSignal(ms, signal);
        },
        addCleanup: (run) => cleanup.add(check.id, run),
      };
      try {
        grade = check.grade(await deadline.run(() => check.observe(ctx)));
      } catch (error) {
        grade = {
          verdict: "could-not-run",
          message:
            error instanceof RuleCouldNotRun
              ? error.message
              : `the check stopped early: ${error instanceof Error ? error.message : String(error)}`,
        };
        if (error instanceof RuleCouldNotRun && error.missingInput) {
          setupGap = needsSetupDetails(error.missingInput);
        }
      }
      // Before the cleanup, whose own requests had no part in the verdict.
      for (const { end } of streams) {
        if (end?.kind === "error") refusals.push(end);
      }
      setupGap ??=
        loginGap(manager, serverId, refusals) ??
        receiverGap(ctx, subscribes) ??
        argumentsGap(chosen, target, refusals);
      // Save the grade while teardown runs. A stalled unsubscribe must not
      // erase a finished verdict or allow another observer to start.
      const closing = cleanup.close();
      try {
        deadline.check();
        results.set(check.id, toResult(check, grade, startedAt, setupGap));
        await save(finish());
        deadline.check();
      } finally {
        const errors = await closing;
        cleanupErrors.push(...errors);
        if (errors.length) unsafeToSubscribe = true;
      }
      deadline.check();
      return;
    }
    deadline.check();
    if (grade)
      results.set(check.id, toResult(check, grade, startedAt, setupGap));
    await save(finish());
  }
}
