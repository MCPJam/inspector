import {
  CONFORMANCE_EVENTS_ENV,
  conformanceEventsEnabled,
  createEventsDeadline,
  eventsConformanceCheckIds,
  eventsCheckInputsSchema,
  interruptedEventsResult,
  MAX_REPLAY_LIMIT,
} from "@mcpjam/sdk";
import { Command } from "commander";
import {
  generateWebhookSecret,
  MAX_TIMER_MS,
  type EventsProfile,
} from "@mcpjam/sdk/events";
import {
  assertEventsDeclaredOrForced,
  requireCallbackUrl,
  insecureModeWarning,
  listAllServerEvents,
  parseEventArguments,
  withEventsErrors,
} from "../lib/events-cli.js";
import {
  parseConformanceCheckIds,
  parseConformanceEventArguments,
  parseConformanceTargets,
  planConformanceReceiver,
  renderEventsConformanceTable,
  runEventsConformanceForCli,
} from "../lib/events-conformance.js";
import {
  buildConformanceTrigger,
  parseConformanceTrigger,
  toSdkConformanceTrigger,
} from "../lib/events-conformance-trigger.js";
import { conformanceExitCode } from "../lib/conformance-exit-code.js";
import { captureConformanceRunEvent } from "../lib/telemetry.js";
import { setProcessExitCode, usageError } from "../lib/output.js";
import {
  addHostOption,
  addRetryOptions,
  addSharedServerOptions,
  parseNonNegativeInteger,
  parseJsonRecord,
} from "../lib/server-config.js";
import {
  addEventArgsOption,
  addEventsTargetOptions,
  buildContext,
  positiveInteger,
  withEventsConnection,
  writeEventsResult,
  type EventsCommandOptions,
  type EventsContext,
  type EventsTargetOptions,
} from "./events-context.js";
import { resolveSecretFile, type ResolvedSecret } from "../lib/events-secret.js";
import { registerWatch } from "./events-watch.js";

export type { EventsCommandOptions, EventsTargetOptions } from "./events-context.js";
export type { EventsWatchOptions } from "./events-watch.js";

/**
 * `mcpjam events` — MCP Events Beta and legacy profiles.
 *
 * Every verb connects directly to the server you name, like `tools call`.
 * The lifecycle rules live in `@mcpjam/sdk/events` (coordinator, push runtime,
 * in-memory inbox); these commands are a terminal front end for them.
 */

export interface EventsSubscribeOptions extends EventsCommandOptions {
  callbackUrl?: string;
  ttlMs?: number;
  expiry?: boolean;
  secretFile?: string;
  insecureCallback?: boolean;
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

function registerList(events: Command): void {
  addEventsTargetOptions(
    events
      .command("list")
      .description(
        "Report the selected Events capability and all event types. Exits 2 when the capability is absent, unless --force.",
      ),
  ).action(async (options: EventsCommandOptions, command: Command) => {
    const ctx = buildContext(options, command);
    const result = await withEventsConnection(options, ctx, async (manager, serverId) => {
      const support = assertEventsDeclaredOrForced(manager, serverId, {
        profile: ctx.profile,
        force: options.force,
        serverLabel: ctx.target,
        warn: ctx.warn,
      });
      const captured = manager.getCapturedEventsCapability(serverId);
      const eventTypes = await withEventsErrors("events/list", () =>
        listAllServerEvents(manager, serverId, { allowUndeclared: options.force }),
      );
      return {
        support,
        rawCapabilities: captured?.rawCapabilities ?? null,
        ...(captured?.protocolVersion ? { protocolVersion: captured.protocolVersion } : {}),
        profile: ctx.profile.id,
        events: eventTypes,
      };
    });
    writeEventsResult(result, ctx);
  });
}

// ---------------------------------------------------------------------------
// poll
// ---------------------------------------------------------------------------

function registerPoll(events: Command): void {
  addEventsTargetOptions(
    addEventArgsOption(
      events
        .command("poll")
        .description(
          "Send one events/poll and print the result. A null cursor (the default) starts from now: it returns no events, only the cursor to poll from next.",
        )
        .argument("<name>", "Event name, from `events list`")
        .option("--cursor <cursor>", "Resume from this cursor (default: null, start from now)")
        .option("--max-events <n>", "maxEvents for the request", positiveInteger("Max events"))
        .option("--max-age-ms <ms>", "maxAgeMs for the request", (value: string) =>
          parseNonNegativeInteger(value, "Max age"),
        ),
    ),
  ).action(async (name: string, options: EventsCommandOptions, command: Command) => {
    const ctx = buildContext(options, command);
    const eventArguments = parseEventArguments(options.eventArgs);
    if (!ctx.profile.deliveryModes.value.includes("poll")) {
      ctx.status(
        `Note: profile ${ctx.profile.id} never polls (it uses ${ctx.profile.deliveryModes.value.join(", ")}); this poll is a direct probe of the server.`,
      );
    }
    const result = await withEventsConnection(options, ctx, async (manager, serverId) => {
      assertEventsDeclaredOrForced(manager, serverId, {
        profile: ctx.profile,
        force: options.force,
        serverLabel: ctx.target,
        warn: ctx.warn,
      });
      return withEventsErrors("events/poll", () =>
        manager.pollServerEvents(
          serverId,
          {
            name,
            arguments: eventArguments,
            cursor: options.cursor ?? null,
            ...(options.maxEvents !== undefined ? { maxEvents: options.maxEvents } : {}),
            ...(options.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
          },
          { allowUndeclared: options.force },
        ),
      );
    });
    writeEventsResult(result, ctx);
  });
}

// ---------------------------------------------------------------------------
// subscribe / unsubscribe
// ---------------------------------------------------------------------------

/**
 * Without `--secret-file` the generated secret is not saved anywhere, so say
 * so; with one, `resolveSecretFile` reads or writes it (shared with watch).
 */
function resolveSecret(secretFile: string | undefined, ctx: EventsContext): ResolvedSecret {
  if (secretFile === undefined) {
    ctx.warn(
      "Warning: no --secret-file, so the generated webhook secret is not saved anywhere and your receiver cannot verify deliveries. Pass --secret-file <path> to keep it.",
    );
    return { secret: generateWebhookSecret(), source: "generated" };
  }
  return resolveSecretFile(secretFile, ctx.warn);
}

function defaultTtlMs(profile: EventsProfile): number | null | undefined {
  const requested = profile.requestedTtlMs.value;
  return typeof requested === "number" || requested === null ? requested : undefined;
}

function registerSubscribe(events: Command): void {
  addEventsTargetOptions(
    addEventArgsOption(
      events
        .command("subscribe")
        .description(
          "Send one events/subscribe for a webhook receiver you run yourself, and print the result. The secret is generated unless --secret-file already holds one, and is written only to --secret-file (0600) — never printed.",
        )
        .argument("<name>", "Event name, from `events list`")
        .option("--callback-url <url>", "Your receiver's https callback URL (required)")
        .option("--ttl-ms <ms>", "Requested subscription lifetime", positiveInteger("TTL"))
        .option("--no-expiry", "Request no expiry (ttlMs: null)")
        .option(
          "--secret-file <path>",
          "Read the webhook secret from this file (one line: whsec_ + base64 of 24–64 bytes), or write a newly generated one to it (mode 0600)",
        )
        .option("--cursor <cursor>", "Replay from this cursor (default: null, start from now)")
        .option("--max-age-ms <ms>", "maxAgeMs for the request", (value: string) =>
          parseNonNegativeInteger(value, "Max age"),
        )
        .option(
          "--insecure-callback",
          "Allow a plain-http --callback-url. For local development. Servers that require HTTPS will reject this callback.",
        ),
    ),
  ).action(async (name: string, options: EventsSubscribeOptions, command: Command) => {
    const ctx = buildContext(options, command);
    const eventArguments = parseEventArguments(options.eventArgs);
    if (!options.callbackUrl) throw usageError("--callback-url is required.");
    const callback = requireCallbackUrl(options.callbackUrl, {
      flag: "--callback-url",
      insecureFlag: "--insecure-callback",
      allowInsecure: options.insecureCallback === true,
    });
    if (options.ttlMs !== undefined && options.expiry === false) {
      throw usageError("Pass --ttl-ms or --no-expiry, not both.");
    }
    const ttlMs = options.expiry === false ? null : (options.ttlMs ?? defaultTtlMs(ctx.profile));
    if (callback.insecure) {
      ctx.warn(insecureModeWarning("--insecure-callback", callback.url.toString()));
    }
    const secret = resolveSecret(options.secretFile, ctx);

    const result = await withEventsConnection(options, ctx, async (manager, serverId) => {
      assertEventsDeclaredOrForced(manager, serverId, {
        profile: ctx.profile,
        force: options.force,
        serverLabel: ctx.target,
        warn: ctx.warn,
      });
      return withEventsErrors("events/subscribe", () =>
        manager.subscribeServerEvents(
          serverId,
          {
            name,
            arguments: eventArguments,
            delivery: { url: callback.url.toString(), secret: secret.secret },
            cursor: options.cursor ?? null,
            ...(options.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : {}),
            ...(ttlMs !== undefined ? { ttlMs } : {}),
          },
          { allowUndeclared: options.force },
        ),
      );
    });
    ctx.status(
      secret.path
        ? `Subscribed. Webhook secret ${secret.source === "file" ? "read from" : "written to"} ${secret.path}.`
        : "Subscribed.",
    );
    writeEventsResult(result, ctx);
  });
}

function registerUnsubscribe(events: Command): void {
  addEventsTargetOptions(
    addEventArgsOption(
      events
        .command("unsubscribe")
        .description(
          'Send events/unsubscribe for a webhook subscription and print {"outcome": "removed" | "already-gone"}',
        )
        .argument("<name>", "Event name the subscription is for")
        .option("--callback-url <url>", "The callback URL the subscription was made with (required)"),
    ),
  ).action(async (name: string, options: EventsSubscribeOptions, command: Command) => {
    const ctx = buildContext(options, command);
    const eventArguments = parseEventArguments(options.eventArgs);
    if (!options.callbackUrl) throw usageError("--callback-url is required.");
    let url: URL;
    try {
      url = new URL(options.callbackUrl);
    } catch {
      throw usageError(`--callback-url is not a valid URL: ${options.callbackUrl}`);
    }
    const outcome = await withEventsConnection(options, ctx, async (manager, serverId) => {
      assertEventsDeclaredOrForced(manager, serverId, {
        profile: ctx.profile,
        force: options.force,
        serverLabel: ctx.target,
        warn: ctx.warn,
      });
      return withEventsErrors("events/unsubscribe", () =>
        manager.unsubscribeServerEvents(
          serverId,
          { name, arguments: eventArguments, delivery: { url: url.toString() } },
          { allowUndeclared: options.force },
        ),
      );
    });
    writeEventsResult({ outcome }, ctx);
  });
}

// ---------------------------------------------------------------------------
// conformance
// ---------------------------------------------------------------------------

export interface EventsConformanceOptions extends EventsTargetOptions {
  checkInputs?: string;
  eventArgs?: string[];
  target?: string[];
  triggerWait?: boolean;
  triggerTool?: string;
  triggerArgs?: string;
  triggerUrl?: string;
  triggerBody?: string;
  triggerHeader?: string[];
  waitMs?: number;
  runTimeoutSeconds?: number;
  replayLimit?: number;
  tlsCert?: string;
  tlsKey?: string;
  publicUrl?: string;
  listen?: string;
  insecureLocalReceiver?: boolean;
  checks?: string[];
  heartbeatWaitMs?: number;
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function registerConformance(events: Command): void {
  addHostOption(
    addRetryOptions(
      addSharedServerOptions(
        events
          .command("conformance")
          .description(
            "Run the profile-aware MCP Events conformance checks (MUST fails, SHOULD warns). " +
              "The delivery checks need an event published during the run: pass --trigger-tool or --trigger-url. " +
              "Result JSON on stdout, a table on stderr. Exit 0 passed, 1 failed, 3 incomplete.",
          )
          .option(
            "--profile <profile>",
            'Profile to judge by: "beta", "draft" or "chatgpt" (default: negotiated Events version)',
          )
          .option(
            "--protocol-version <version>",
            "Pin the MCP protocol version (e.g. 2026-07-28). HTTP targets only.",
          )
          .option(
            "--event-args <name=json>",
            "Subscription arguments for one event type, as <eventName>=<json>. Repeat for several. Required fields are never invented.",
            collect,
            [],
          )
          .option("--check-inputs <json>", "Explicit event and trigger per check ID (JSON or @file). Each delivery check fires separately.")
          .option(
            "--target <mode=eventName>",
            "Select a specific event per delivery mode (webhook, poll, or push). Repeat for multiple modes.",
            collect,
            [],
          )
          .option(
            "--trigger-wait",
            "Wait for a real external event without sending a tool call or HTTP request. Can't be combined with --trigger-tool or --trigger-url.",
          )
          .option(
            "--trigger-tool <name>",
            "Call this tool to make the server publish a matching event during the run, so the delivery checks can run. Can't be combined with --trigger-url.",
          )
          .option("--trigger-args <json>", "Arguments for --trigger-tool, as a JSON object")
          .option(
            "--trigger-url <url>",
            "POST to this http(s) URL to make the server publish a matching event, for servers with no tool that does it. Each distinct event and argument combination can send a separate POST. Can't be combined with --trigger-tool.",
          )
          .option(
            "--trigger-body <json>",
            "JSON object sent as the body of each --trigger-url POST, as inline JSON, @file or - for stdin (default: empty body)",
          )
          .option(
            "--trigger-header <header>",
            'HTTP header for each --trigger-url request, in "Name: value" format. Repeat for several. Values are never printed.',
            collect,
          )
          .option(
            "--run-timeout-seconds <seconds>",
            "Time for connection and all Events checks together (default 300 seconds)",
            (value: string) => {
              const seconds = positiveInteger("Run timeout")(value);
              if (seconds * 1_000 > MAX_TIMER_MS) {
                throw usageError(`Run timeout must be at most ${Math.floor(MAX_TIMER_MS / 1_000)} seconds.`);
              }
              return seconds;
            },
          )
          .option(
            "--wait-ms <ms>",
            "Deprecated and ignored. Use --run-timeout-seconds.",
            positiveInteger("Wait"),
          )
          .option(
            "--replay-limit <n>",
            `How many missed events your server sends at most when a client comes back with an old cursor (1 to ${MAX_REPLAY_LIMIT}). events-5 fires your trigger until one more event than that has arrived. Without it, or without a trigger, events-5 is skipped.`,
            positiveInteger("Replay limit"),
          )
          .option("--tls-cert <path>", "PEM certificate for an https receiver (with --tls-key)")
          .option("--tls-key <path>", "PEM private key for an https receiver (with --tls-cert)")
          .option(
            "--public-url <origin>",
            "https origin that forwards to the receiver (e.g. a tunnel)",
          )
          .option(
            "--listen <host:port>",
            "Where the receiver listens (default 127.0.0.1:0)",
          )
          .option(
            "--insecure-local-receiver",
            "Allow HTTP for local testing. Accepting HTTP fails the selected HTTPS check.",
          )
          .option(
            "--checks <ids>",
            "Comma-separated check ids to run (default: all but events-push-heartbeat). " +
              "With MCPJAM_CONFORMANCE_EVENTS_ENABLED=1 only the rule checks (events-1 …) run. " +
              "The push-only and SHOULD ones also need MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS=1.",
            collect,
            [],
          )
          .option(
            "--heartbeat-wait-ms <ms>",
            "events-push-heartbeat wait window (default 65000)",
            positiveInteger("Heartbeat wait"),
          ),
      ),
    ),
  ).action(async (options: EventsConformanceOptions, command: Command) => {
    const ctx = buildContext(options, command);
    if (options.waitMs !== undefined) {
      ctx.warn("Warning: --wait-ms is ignored. Use --run-timeout-seconds for the entire run.");
    }
    const eventArguments = parseConformanceEventArguments(options.eventArgs);
    const checkIds = parseConformanceCheckIds(options.checks);
    const perCheck = options.checkInputs !== undefined;
    if (perCheck && (options.target?.length || options.eventArgs?.length ||
      options.triggerWait || options.triggerTool !== undefined || options.triggerUrl !== undefined ||
      options.triggerArgs !== undefined || options.triggerBody !== undefined || options.triggerHeader?.length)) {
      throw usageError("--check-inputs cannot be combined with --target, --event-args or --trigger-*.");
    }
    const parsed = perCheck
      ? eventsCheckInputsSchema.safeParse(parseJsonRecord(options.checkInputs, "--check-inputs"))
      : undefined;
    if (parsed && !parsed.success) throw usageError("Invalid --check-inputs. Supply a map of check IDs to event names, arguments, optional triggers and an optional replayLimit.");
    const receiverPlan = planConformanceReceiver(options);
    const triggerPlan = parseConformanceTrigger(options);
    const sdkTrigger = toSdkConformanceTrigger(triggerPlan);
    const parsedTargets = parseConformanceTargets(options.target, eventArguments, sdkTrigger);
    const targets =
      parsedTargets ??
      (sdkTrigger?.kind === "wait"
        ? {
            webhook: { eventName: "", trigger: sdkTrigger },
            poll: { eventName: "", trigger: sdkTrigger },
            push: { eventName: "", trigger: sdkTrigger },
          }
        : undefined);
    if (receiverPlan?.insecure) {
      ctx.warn(
        insecureModeWarning(
          "--insecure-local-receiver",
          receiverPlan.publicOrigin ?? `http://${receiverPlan.host}`,
        ),
      );
    }

    if (options.replayLimit !== undefined) {
      if (options.replayLimit > MAX_REPLAY_LIMIT) {
        throw usageError(`Replay limit must be ${MAX_REPLAY_LIMIT} or less.`);
      }
      if (!conformanceEventsEnabled()) {
        ctx.warn(
          `--replay-limit has no effect: only events-5 uses it, and it runs with ${CONFORMANCE_EVENTS_ENV}=1.`,
        );
      }
    }

    if (options.heartbeatWaitMs !== undefined && conformanceEventsEnabled()) {
      ctx.warn(
        "--heartbeat-wait-ms has no effect on the rule checks: they wait as long as the server's own heartbeat interval asks.",
      );
    }

    captureConformanceRunEvent("events", "single");
    const startedAt = Date.now();
    const deadline = createEventsDeadline(options);
    const result = await withEventsConnection(options, ctx, (manager, serverId) => {
      const triggerEvent = targets
        ? undefined
        : buildConformanceTrigger(triggerPlan, ctx, { manager, serverId });
      return runEventsConformanceForCli({
        manager,
        serverId,
        profile: ctx.profile.id,
        ...(receiverPlan ? { receiverPlan } : {}),
        ...(targets ? { targets } : {}),
        ...(parsed ? { checkInputs: parsed.data } : {eventArguments}),
        ...(triggerEvent ? { triggerEvent } : {}),
        runTimeoutSeconds: options.runTimeoutSeconds,
        setupDeadline: deadline,
        ...(options.replayLimit !== undefined ? { replayLimit: options.replayLimit } : {}),
        ...(checkIds ? { checkIds } : {}),
        ...(options.heartbeatWaitMs !== undefined
          ? { pushHeartbeatWaitMs: options.heartbeatWaitMs }
          : {}),
        status: ctx.status,
      });
    }, deadline.signal).catch((error: unknown) => {
      if (!deadline.timedOut()) throw error;
      return interruptedEventsResult({
        profile: ctx.profile.id,
        target: ctx.target,
        checkIds: checkIds ?? eventsConformanceCheckIds().filter(id => id !== "events-push-heartbeat"),
        durationMs: Date.now() - startedAt,
        timedOut: true,
        startedIds: new Set(),
      });
    }).finally(deadline.dispose);

    writeEventsResult(result, ctx);
    ctx.status(renderEventsConformanceTable(result));
    const exitCode = conformanceExitCode(result);
    if (exitCode !== 0) setProcessExitCode(exitCode);
  });
}

export function registerEventsCommands(program: Command): void {
  const events = program
    .command("events")
    .description(
      "List, poll, watch, subscribe to and conformance-check MCP Events (poll, push and webhook)",
    );
  registerList(events);
  registerPoll(events);
  registerWatch(events);
  registerSubscribe(events);
  registerUnsubscribe(events);
  registerConformance(events);
}
