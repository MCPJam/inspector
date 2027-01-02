/**
 * `mcpjam events conformance` — a terminal front end for the SDK's
 * profile-aware MCP Events conformance runner (`runEventsConformance`).
 *
 * The runner owns every check and verdict. This module only:
 *   - turns flags into the runner's inputs (per-event arguments, checks, a
 *     trigger that calls a tool);
 *   - starts the conformance receiver the webhook checks deliver to, when the
 *     flags make one reachable (local TLS, a public https origin, or the
 *     labelled plain-http override), and always closes it;
 *   - renders the human table.
 *
 * Without a receiver, receiver-dependent checks need setup. The other
 * checks still run and receive their normal grades.
 */

import { readFileSync } from "node:fs";
import {
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV,
  conformanceEventsEnabled,
  conformanceEventsPushAndShouldsEnabled,
  createEventsDeadline,
  EVENTS_RULE_CHECK_CATALOG,
  eventsConformanceCheckIds,
  isMissingInputCheck,
  missingInputMessage,
  runEventsConformance,
  startEventsConformanceReceiver,
  type EventsCheckId,
  type EventsCheckResult,
  type EventsConformanceReceiver,
  type EventsConformanceResult,
  type EventsConformanceTargets,
  type EventsConformanceTrigger,
  type MCPClientManager,
} from "@mcpjam/sdk";
import type { DeliveryMode, EventsProfileId } from "@mcpjam/sdk/events";
import { requireCallbackUrl, parseListenAddress, redactSecrets } from "./events-cli.js";
import { usageError } from "./output.js";
import { parseJsonRecord } from "./server-config.js";

export interface EventsConformanceReceiverPlan {
  tls?: { cert: string; key: string };
  publicOrigin?: string;
  host: string;
  port: number;
  /** Plain HTTP is labelled for local development. */
  insecure: boolean;
}

/**
 * `--event-args <name>=<json>`, repeatable. The runner never invents
 * subscription arguments, so an event whose schema requires fields not
 * supplied here is reported `could-not-run` naming them.
 */
export function parseConformanceEventArguments(
  values: string[] | undefined,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const raw of values ?? []) {
    const separator = raw.indexOf("=");
    if (separator <= 0) {
      throw usageError(
        `--event-args must be <eventName>=<json> (got "${raw}"). Repeat it for several events.`,
      );
    }
    const name = raw.slice(0, separator).trim();
    const value = raw.slice(separator + 1);
    if (!name) throw usageError(`--event-args is missing the event name: "${raw}".`);
    if (name in out) throw usageError(`--event-args names "${name}" twice.`);
    out[name] = parseJsonRecord(value, `--event-args ${name}`) ?? {};
  }
  return out;
}

const VALID_DELIVERY_MODES = new Set<string>(["webhook", "poll", "push"]);

/**
 * `--target <mode>=<eventName>`, repeatable (mode = webhook | poll | push).
 */
export function parseConformanceTargets(
  values: string[] | undefined,
  eventArguments: Record<string, Record<string, unknown>>,
  trigger?: EventsConformanceTrigger,
): EventsConformanceTargets | undefined {
  if (!values || values.length === 0) return undefined;
  const targets: EventsConformanceTargets = {};
  for (const raw of values) {
    const separator = raw.indexOf("=");
    if (separator <= 0) {
      throw usageError(
        `--target must be <mode>=<eventName> (got "${raw}"). Mode is webhook, poll, or push.`,
      );
    }
    const mode = raw.slice(0, separator).trim();
    const eventName = raw.slice(separator + 1).trim();
    if (!VALID_DELIVERY_MODES.has(mode)) {
      throw usageError(
        `Unknown delivery mode "${mode}" in --target. Expected webhook, poll, or push.`,
      );
    }
    if (!eventName) {
      throw usageError(`--target is missing the event name: "${raw}".`);
    }
    const typedMode = mode as DeliveryMode;
    if (targets[typedMode]) {
      throw usageError(`--target specifies mode "${mode}" twice.`);
    }
    targets[typedMode] = {
      eventName,
      ...(eventArguments[eventName] ? { arguments: eventArguments[eventName] } : {}),
      ...(trigger ? { trigger } : {}),
    };
  }
  return targets;
}

/** The rule checks a run leaves out until their own switch is on. */
function heldChecks(): string[] {
  if (!conformanceEventsEnabled() || conformanceEventsPushAndShouldsEnabled())
    return [];
  return EVENTS_RULE_CHECK_CATALOG.filter(
    ({ pushOrShould }) => pushOrShould,
  ).map(({ id }) => id);
}

/**
 * `--checks id,id` (comma-separated, repeatable), validated against the ids
 * the runner will accept: the original checks, or only the rule checks when
 * `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on. A push-only or a SHOULD rule check
 * also needs `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS`, and the error says so.
 */
export function parseConformanceCheckIds(
  values: string[] | undefined,
  known: readonly string[] = eventsConformanceCheckIds(),
  held: readonly string[] = heldChecks(),
): EventsCheckId[] | undefined {
  const ids = (values ?? [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  if (ids.length === 0) return undefined;
  const unknown = ids.filter((id) => !known.includes(id));
  const waiting = [...new Set(unknown.filter((id) => held.includes(id)))];
  if (waiting.length > 0) {
    throw usageError(
      `${waiting.join(", ")} ${waiting.length === 1 ? "is" : "are"} off by default. ` +
        `Set ${CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV}=1 to run the push-only and SHOULD checks.`,
    );
  }
  if (unknown.length > 0) {
    throw usageError(
      `Unknown check id${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ` +
        `Known: ${known.join(", ")}`,
    );
  }
  return [...new Set(ids)] as EventsCheckId[];
}

function readPem(path: string, flag: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw usageError(`Cannot read ${flag} ${path}.`, {
      source: (error as NodeJS.ErrnoException).code ?? String(error),
    });
  }
}

/** Which receiver (if any) the webhook checks can use, from the flags. */
export function planConformanceReceiver(options: {
  tlsCert?: string;
  tlsKey?: string;
  publicUrl?: string;
  listen?: string;
  insecureLocalReceiver?: boolean;
}): EventsConformanceReceiverPlan | undefined {
  if ((options.tlsCert === undefined) !== (options.tlsKey === undefined)) {
    throw usageError("--tls-cert and --tls-key must be passed together.");
  }
  const tls =
    options.tlsCert !== undefined && options.tlsKey !== undefined
      ? {
          cert: readPem(options.tlsCert, "--tls-cert"),
          key: readPem(options.tlsKey, "--tls-key"),
        }
      : undefined;
  const insecureFlag = options.insecureLocalReceiver === true;
  if (tls && insecureFlag && options.publicUrl === undefined) {
    throw usageError(
      "--insecure-local-receiver serves plain http; it cannot be combined with --tls-cert/--tls-key.",
    );
  }
  if (!tls && options.publicUrl === undefined && !insecureFlag) {
    if (options.listen !== undefined) {
      throw usageError(
        "--listen needs a receiver: pass --tls-cert/--tls-key, --public-url, or --insecure-local-receiver.",
      );
    }
    return undefined;
  }
  let publicOrigin: string | undefined;
  let insecure = !tls && insecureFlag;
  if (options.publicUrl !== undefined) {
    const checked = requireCallbackUrl(options.publicUrl, {
      flag: "--public-url",
      insecureFlag: "--insecure-local-receiver",
      allowInsecure: insecureFlag,
    });
    if (checked.url.pathname !== "/") {
      throw usageError(
        "--public-url must be a bare origin (the conformance receiver serves /i/<inbox>/s/<slot> at the root).",
      );
    }
    publicOrigin = checked.url.origin;
    insecure = checked.insecure;
  }
  const listen = parseListenAddress(options.listen);
  return {
    ...(tls ? { tls } : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    host: listen.host,
    port: listen.port,
    insecure,
  };
}

export interface RunEventsConformanceForCliArgs {
  manager: MCPClientManager;
  serverId: string;
  profile: EventsProfileId;
  receiverPlan?: EventsConformanceReceiverPlan;
  checkInputs?: import("@mcpjam/sdk").EventsConformanceConfig["checkInputs"];
  targets?: EventsConformanceTargets;
  eventArguments?: Record<string, Record<string, unknown>>;
  triggerEvent?: (eventName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<void>;
  runTimeoutSeconds?: number;
  setupDeadline?: ReturnType<typeof createEventsDeadline>;
  replayLimit?: number;
  checkIds?: EventsCheckId[];
  pushHeartbeatWaitMs?: number;
  status?: (message: string) => void;
}

/** Whether a run without a receiver leaves a check it was asked for unjudged. */
export function missesReceiver(
  checkIds: readonly string[] | undefined,
  ruleChecks: boolean = conformanceEventsEnabled(),
  catalog: ReadonlyArray<{ id: string; needsReceiver: boolean }> = EVENTS_RULE_CHECK_CATALOG,
): boolean {
  if (!ruleChecks) return true;
  return catalog.some(
    ({ id, needsReceiver }) => needsReceiver && (checkIds?.includes(id) ?? true),
  );
}

/** Start the receiver the plan asks for, run the SDK runner, close the receiver. */
export async function runEventsConformanceForCli(
  args: RunEventsConformanceForCliArgs,
): Promise<EventsConformanceResult> {
  let receiver: EventsConformanceReceiver | undefined;
  const deadline = args.setupDeadline ?? createEventsDeadline(args);
  try {
    if (args.receiverPlan) {
      receiver = await startEventsConformanceReceiver({
        ...(args.receiverPlan.tls ? { tls: args.receiverPlan.tls } : {}),
        host: args.receiverPlan.host,
        port: args.receiverPlan.port,
        ...(args.receiverPlan.publicOrigin
          ? { publicOrigin: args.receiverPlan.publicOrigin }
          : {}),
      });
      args.status?.(`Conformance receiver: callback origin ${receiver.origin}.`);
    } else if (missesReceiver(args.checkIds)) {
      args.status?.(
        "Checks that need webhook delivery require --tls-cert/--tls-key or --public-url.",
      );
    }
    // Hand the remaining budget to the SDK. Its cleanup must still have
    // access to the connection after an interrupted check.
    deadline.check();
    deadline.dispose();
    return await runEventsConformance({
      // The CLI counts the run itself, under its own opt-outs.
      __suppressTelemetry: true,
      manager: args.manager,
      serverId: args.serverId,
      profile: args.profile,
      ...(receiver ? { receiver } : {}),
      ...(args.checkInputs ? {checkInputs: args.checkInputs} : {}),
      ...(args.targets ? { targets: args.targets } : {}),
      ...(args.eventArguments ? { eventArguments: args.eventArguments } : {}),
      ...(args.triggerEvent ? { triggerEvent: args.triggerEvent } : {}),
      runTimeoutSeconds: args.runTimeoutSeconds,
      remainingRunTimeoutMs: deadline.remainingMs(),
      ...(args.replayLimit !== undefined ? { replayLimit: args.replayLimit } : {}),
      ...(args.checkIds ? { checkIds: args.checkIds } : {}),
      ...(args.pushHeartbeatWaitMs !== undefined
        ? { pushHeartbeatWaitMs: args.pushHeartbeatWaitMs }
        : {}),
      ...(args.status
        ? {
            onProgress: (event) => {
              if (event.phase === "modes_ready" && event.triggerKind === "wait") {
                const safeEventName = Array.from(
                  JSON.stringify(event.eventName),
                  (ch) => {
                    const code = ch.charCodeAt(0);
                    return code >= 0x7f && code <= 0x9f
                      ? `\\u${code.toString(16).padStart(4, "0")}`
                      : ch;
                  },
                ).join("");
                args.status?.(
                  `Listeners ready — waiting for external ${safeEventName} event (${event.modes.join(", ")})...`,
                );
              }
            },
          }
        : {}),
    });
  } finally {
    deadline.dispose();
    await receiver?.close();
  }
}

const STATUS_LABEL: Record<EventsCheckResult["status"], string> = {
  passed: "PASS",
  failed: "FAIL",
  warned: "WARN",
  skipped: "SKIP",
};

/**
 * A rule check (`events-1` …) that could not run is a warning: the rule applies
 * and nothing was learned about it. It is a skip when the rule does not apply,
 * or when the run only lacks setup, like a login or a webhook receiver.
 */
function isRuleWarning(check: EventsCheckResult): boolean {
  return (
    /^events-\d+$/.test(check.id) &&
    check.skipReason === "could-not-run" &&
    !isMissingInputCheck(check)
  );
}

/**
 * A passed row needs no message, unless the check asks for what is off limits:
 * any refusal passes it, and only the server's error tells a missing permission
 * from a wrong name.
 */
function showsMessage(check: EventsCheckResult): boolean {
  return (
    check.status !== "passed" ||
    EVENTS_RULE_CHECK_CATALOG.some(
      ({ id, namesOffLimits }) => id === check.id && namesOffLimits,
    )
  );
}

/** The human table for stderr. Never contains secrets. */
export function renderEventsConformanceTable(result: EventsConformanceResult): string {
  const idWidth = Math.max(...result.checks.map((check) => check.id.length), 10);
  const lines = [
    `MCP Events conformance — profile ${result.profile}${
      result.protocolVersion ? `, protocol ${result.protocolVersion}` : ""
    }`,
  ];
  for (const check of result.checks) {
    if (isMissingInputCheck(check)) {
      const label = check.details?.missingInput === "eventsEvent" ? "NEEDS INPUT" : "NEEDS SETUP";
      lines.push(`  ${label}  ${check.id.padEnd(idWidth)} — ${missingInputMessage(check)}`);
      continue;
    }
    const note = showsMessage(check)
      ? ` — ${check.skipReason ? `${check.skipReason}: ` : ""}${check.message}`
      : "";
    lines.push(
      `  ${isRuleWarning(check) ? "WARN" : STATUS_LABEL[check.status]}  ${check.strength.padEnd(6)}  ${check.id.padEnd(idWidth)}  ${check.title}${note}`,
    );
  }
  const { passed, failed } = result.summary;
  const ruleWarnings = result.checks.filter(isRuleWarning).length;
  const warned = result.summary.warned + ruleWarnings;
  const skipped = result.summary.skipped - ruleWarnings;
  lines.push(
    `Outcome: ${result.outcome} (${passed} passed, ${failed} failed, ${warned} warned, ${skipped} skipped)${
      result.overrides.length > 0
        ? `; overrides: ${result.overrides.join(", ")}`
        : ""
    }`,
  );
  return redactSecrets(lines.join("\n"));
}
