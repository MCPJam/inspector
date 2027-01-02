import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Command } from "commander";
import { withCliTelemetryPolicy } from "@mcpjam/sdk";
import type { TunnelEvent } from "@mcpjam/sdk/internal/telemetry";
import { deploymentPolicy } from "@mcpjam/sdk/internal/deployment";
import { isV1ErrorCode } from "@mcpjam/sdk/public-api";
import { PostHog } from "posthog-node";
import {
  argvOptsOutOfTelemetry,
  recordCommandOutcome,
  resolveRegisteredCommandPath,
  UNKNOWN_COMMAND,
  type CommandOutcome,
} from "./command-outcome.js";
import { isEvalRunErrorCode } from "./eval-run-telemetry.js";
import type { McpJamToolCall } from "./mcp-tool-runner.js";
import {
  getUpdateCacheDir,
  type CachePathOptions,
  type StderrLike,
} from "./update-notifier.js";

const POSTHOG_KEY = "phc_dTOPniyUNU2kD8Jx8yHMXSqiZHM8I91uWopTMX6EBE9";
const POSTHOG_HOST = "https://us.i.posthog.com";
const TELEMETRY_STATE_FILE = "telemetry.json";
const TELEMETRY_EVENT_NAME = "cli_command";
/** One per conformance run, the same name the SDK and the Inspector send. */
const CONFORMANCE_EVENT_NAME = "conformance_run_triggered";
const TELEMETRY_STATE_VERSION = 1;
const DEFAULT_FLUSH_TIMEOUT_MS = 3_000;
/** A forced quit was asked for twice, so it waits on telemetry for less. */
const FORCED_EXIT_FLUSH_TIMEOUT_MS = 1_000;
const INTERRUPTED_EXIT_CODE = 130;

const SAFE_ERROR_CODES = new Set([
  "USAGE_ERROR",
  "OPERATIONAL_ERROR",
  "UNSUPPORTED",
  "TIMEOUT",
  "AUTH_FAILED",
  "TRANSPORT_ERROR",
  "SERVER_ERROR",
  "NETWORK_ERROR",
  "UNKNOWN_ERROR",
]);

export type TelemetryDisableReason =
  | "managed-settings"
  | "--no-telemetry"
  | "DO_NOT_TRACK"
  | "MCPJAM_TELEMETRY_DISABLED"
  | "unreadable-state"
  | "state";

export type TelemetryTransport = "http" | "stdio";

/** Which conformance family ran. `run` is `conformance run`, which mixes them. */
export type ConformanceSuiteName =
  | "protocol"
  | "oauth"
  | "apps"
  | "tasks"
  | "events"
  | "run";
/** One test, or a suite of several from a config file. */
export type ConformanceRunMode = "single" | "suite";

export interface TelemetryState {
  version: 1;
  enabled: boolean;
  installId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TelemetryStatus {
  enabled: boolean;
  installId: string | null;
  installIdCreated: boolean;
  stateFile: string;
  debugMode: boolean;
  disableReason: TelemetryDisableReason | null;
}

export interface TelemetryEvent {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
}

export interface TelemetryClient {
  capture(event: TelemetryEvent): void | Promise<void>;
  flush(timeoutMs?: number): Promise<void>;
}

export interface TelemetryOptions extends CachePathOptions {
  statePath?: string;
  env?: NodeJS.ProcessEnv;
  stderr?: StderrLike;
  createClient?: () => TelemetryClient;
  createId?: () => string;
  now?: () => Date;
  flushTimeoutMs?: number;
}

export interface TelemetryController {
  flush(): Promise<void>;
  run<T>(command: () => T): T;
}

interface TelemetryDecision {
  enabled: boolean;
  disableReason: TelemetryDisableReason | null;
  state: TelemetryState | null;
  stateFile: string;
  debugMode: boolean;
}

interface ActiveTelemetryRun {
  cliVersion: string;
  options: TelemetryOptions;
  program: Command;
  initializedAtMs: number;
  forcedExitStarted: boolean;
  command?: string;
  commandOptOut: boolean;
  startedAtMs?: number;
  transport?: TelemetryTransport;
  shouldCapture: boolean;
  captured: boolean;
  conformanceCaptured: boolean;
  pendingCaptures: Promise<void>[];
  client?: TelemetryClient;
}

let activeRun: ActiveTelemetryRun | null = null;

function runDecision({ options, commandOptOut }: ActiveTelemetryRun) {
  return resolveTelemetryDecision({ ...options, commandOptOut });
}

export function canSendTelemetry(): boolean {
  if (!activeRun?.shouldCapture) return false;
  try {
    const { enabled, debugMode } = runDecision(activeRun);
    return enabled && !debugMode;
  } catch {
    // A settings error must not interrupt the command or opt anyone in.
    return false;
  }
}

export function getTelemetryStatePath(options: TelemetryOptions = {}): string {
  return options.statePath ?? join(getUpdateCacheDir(options), TELEMETRY_STATE_FILE);
}

// Only a missing file (null) gets first-run defaults. A failed read
// (undefined) could hide an opt-out and must never trigger a repair.
export function readTelemetryState(
  options: TelemetryOptions = {},
): TelemetryState | null | undefined {
  try {
    const path = getTelemetryStatePath(options);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return null;
    const target = entry.isSymbolicLink() ? statSync(path) : entry;
    if (!target.isFile()) return undefined;
    return parseTelemetryState(JSON.parse(readFileSync(path, "utf8"))) ?? undefined;
  } catch {
    // This includes a dangling link and a parent that is no longer a directory.
    return undefined;
  }
}

export function getTelemetryStatus(
  options: TelemetryOptions & { commandOptOut?: boolean } = {},
): TelemetryStatus {
  const decision = resolveTelemetryDecision({
    ...options,
    commandOptOut: options.commandOptOut ?? false,
  });

  return {
    enabled: decision.enabled,
    installId: decision.state?.installId ?? null,
    installIdCreated: Boolean(decision.state?.installId),
    stateFile: decision.stateFile,
    debugMode: decision.debugMode,
    disableReason: decision.disableReason,
  };
}

export function setTelemetryEnabled(
  enabled: boolean,
  options: TelemetryOptions = {},
): TelemetryState {
  const next = nextTelemetryState(enabled, options, readTelemetryState(options));
  writeTelemetryState(getTelemetryStatePath(options), next);
  return next;
}

function nextTelemetryState(
  enabled: boolean,
  options: TelemetryOptions,
  existing?: TelemetryState | null,
): TelemetryState {
  const now = (options.now?.() ?? new Date()).toISOString();
  const installId =
    existing?.installId ?? (enabled ? options.createId?.() ?? randomUUID() : undefined);
  return {
    version: TELEMETRY_STATE_VERSION,
    enabled,
    ...(installId ? { installId } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export function formatTelemetryStatusHuman(status: TelemetryStatus): string {
  const lines = [
    `Telemetry: ${status.enabled ? "enabled" : "disabled"}`,
    `Install ID: ${status.installId ?? "not created yet"}`,
    `State file: ${status.stateFile}`,
    `Debug mode: ${status.debugMode ? "on" : "off"}`,
  ];

  if (status.disableReason) {
    lines.push(`Disable reason: ${status.disableReason}`);
  }

  return `${lines.join("\n")}\n`;
}

export function initTelemetry(
  program: Command,
  cliVersion: string,
  options: TelemetryOptions = {},
): TelemetryController {
  const run: ActiveTelemetryRun = {
    cliVersion,
    options,
    program,
    initializedAtMs: Date.now(),
    forcedExitStarted: false,
    commandOptOut: false,
    shouldCapture: false,
    captured: false,
    conformanceCaptured: false,
    pendingCaptures: [],
  };
  activeRun = run;

  program.hook("preAction", (_thisCommand, actionCommand) => {
    if (activeRun !== run) {
      return;
    }

    const commandPath = getCommandPath(actionCommand);
    run.command = commandPath.join(" ");
    run.commandOptOut = isCommandTelemetryOptedOut(actionCommand);
    run.startedAtMs = Date.now();
    run.transport = detectTransport(actionCommand);
    run.shouldCapture = commandPath[0] !== "telemetry";
    run.captured = false;
    run.conformanceCaptured = false;
  });

  return {
    run: (command) =>
      withCliTelemetryPolicy(() => activeRun === run && canSendTelemetry(), command),
    flush: () => flushRun(run, options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS),
  };
}

async function flushRun(
  run: ActiveTelemetryRun,
  timeoutMs: number,
): Promise<void> {
  const client = run.client;
  if (!client) {
    return;
  }

  try {
    await withTimeout(flushClient(run, client, timeoutMs), timeoutMs);
  } catch {
    // Telemetry is best-effort and must never affect CLI behavior.
  }
}

async function flushClient(
  run: ActiveTelemetryRun,
  client: TelemetryClient,
  timeoutMs: number,
): Promise<void> {
  const pendingCaptures = run.pendingCaptures.splice(0);
  if (pendingCaptures.length > 0) {
    await Promise.allSettled(pendingCaptures);
  }

  await client.flush(timeoutMs);
}

export function captureCommandEvent(
  exitCode: number,
  outcome: CommandOutcome,
  errorCode?: string,
): void {
  const run = activeRun;
  if (
    !run ||
    !run.shouldCapture ||
    run.captured ||
    !run.startedAtMs ||
    !run.command
  ) {
    return;
  }

  run.captured = true;

  try {
    const decision = runDecision(run);
    if (!decision.enabled) {
      return;
    }

    const isCiRun = isCi(run.options.env);
    const properties: Record<string, unknown> = {
      platform: "cli",
      command: run.command,
      success: exitCode === 0,
      exit_code: exitCode,
      outcome,
      duration_ms: Math.max(0, Date.now() - run.startedAtMs),
      cli_version: run.cliVersion,
      os: process.platform,
      arch: process.arch,
      node_version: process.version,
      is_ci: isCiRun,
    };

    if (isCiRun) {
      properties.ci_name = detectCiName(run.options.env);
    }

    if (run.transport) {
      properties.transport = run.transport;
    }

    const safeErrorCode =
      outcome === "error" || outcome === "usage_error"
        ? normalizeTelemetryErrorCode(errorCode, run.command)
        : undefined;
    if (safeErrorCode) {
      properties.error_code = safeErrorCode;
    }

    sendEvent(run, decision, TELEMETRY_EVENT_NAME, properties);
  } catch {
    // Telemetry is best-effort and must never affect CLI behavior.
  }
}

/**
 * Count a usage error. Commander raises most of them while parsing, before
 * `preAction` names the command, so the command is resolved from argv
 * against the registered tree: the longest matching path of registered
 * names, or "(unknown)". Unmatched argv tokens are never sent.
 */
export function captureUsageErrorEvent(
  argv: readonly string[],
  exitCode = 2,
): void {
  const run = activeRun;
  if (!run || run.captured) {
    return;
  }

  if (!run.command) {
    const commandPath = resolveRegisteredCommandPath(run.program, argv);
    run.command =
      commandPath.length > 0 ? commandPath.join(" ") : UNKNOWN_COMMAND;
    run.commandOptOut = argvOptsOutOfTelemetry(argv);
    run.startedAtMs = run.initializedAtMs;
    run.shouldCapture = commandPath[0] !== "telemetry";
  }

  captureCommandEvent(exitCode, "usage_error", "USAGE_ERROR");
}

/**
 * Quit on a signal: a long-running command's second Ctrl+C, or a signal no
 * command handles. Records the run as interrupted, waits at most 1s for
 * telemetry, then exits. Called again while that wait is running, it exits at
 * once.
 */
export async function exitInterrupted(
  exit: (code: number) => void = (code) => process.exit(code),
  exitCode = INTERRUPTED_EXIT_CODE,
): Promise<void> {
  const run = activeRun;
  if (!run || run.forcedExitStarted) {
    exit(exitCode);
    return;
  }

  run.forcedExitStarted = true;
  recordCommandOutcome("interrupted");
  captureCommandEvent(exitCode, "interrupted");
  await flushRun(run, FORCED_EXIT_FLUSH_TIMEOUT_MS);
  exit(exitCode);
}

/**
 * Count one conformance run as `conformance_run_triggered`. Each conformance
 * command calls this right before the SDK runs, and tells the SDK to send
 * nothing itself, so the ping follows the CLI's own opt-outs and install id.
 * At most once per command. Always `run_source: "cli"`, also in CI.
 */
export function captureConformanceRunEvent(
  suite: ConformanceSuiteName,
  mode: ConformanceRunMode,
): void {
  const run = activeRun;
  if (!run || !run.shouldCapture || run.conformanceCaptured || !run.command) {
    return;
  }

  run.conformanceCaptured = true;

  try {
    const decision = runDecision(run);
    if (!decision.enabled) {
      return;
    }

    sendEvent(run, decision, CONFORMANCE_EVENT_NAME, {
      run_source: "cli",
      suite,
      mode,
      cli_version: run.cliVersion,
    });
  } catch {
    // Telemetry is best-effort and must never affect CLI behavior.
  }
}

// Long-lived commands may report multiple events before command exit.
function captureRunEvent(event: string, props: Record<string, unknown>): void {
  const run = activeRun;
  if (!run?.shouldCapture || !run.command) return;
  try {
    const decision = runDecision(run);
    if (!decision.enabled) return;
    sendEvent(run, decision, event, {
      ...props,
      cli_version: run.cliVersion,
    });
  } catch {
    // Telemetry is best-effort and must never affect CLI behavior.
  }
}

export function captureTunnelEvent(
  event: TunnelEvent,
  environment: "production" | "custom",
): void {
  captureRunEvent("tunnel_lifecycle", { ...event, environment });
}

export function captureMcpToolEvent(call: McpJamToolCall): void {
  captureRunEvent("cli_mcp_tool_called", {
    tool: call.tool,
    success: call.success,
    duration_ms: Math.max(0, Math.round(call.durationMs)),
    ...(!call.success && {
      error_code: normalizeTelemetryErrorCode(call.errorCode),
    }),
  });
}

function sendEvent(
  run: ActiveTelemetryRun,
  decision: TelemetryDecision,
  event: string,
  properties: Record<string, unknown>,
): void {
  const distinctId =
    decision.state?.installId ?? firstInstallId(run.options, decision.stateFile);
  if (!distinctId) return;
  if (decision.debugMode) {
    writeDebugPayload(run.options, event, distinctId, properties);
    return;
  }

  const client = getOrCreateClient(run);
  const pendingCapture = client.capture({ distinctId, event, properties });
  if (pendingCapture) {
    // Dropped once settled: `mcpjam mcp` can send one per tool call for hours.
    const settled: Promise<void> = pendingCapture
      .catch(() => {
        // A failed send is dropped, like every other telemetry failure.
      })
      .then(() => {
        const index = run.pendingCaptures.indexOf(settled);
        if (index !== -1) {
          run.pendingCaptures.splice(index, 1);
        }
      });
    run.pendingCaptures.push(settled);
  }
}

function resolveTelemetryDecision(
  options: TelemetryOptions & { commandOptOut: boolean },
): TelemetryDecision {
  const stateFile = getTelemetryStatePath(options);
  const state = readTelemetryState(options);
  const stateReason =
    state === undefined ? "unreadable-state" : state?.enabled === false ? "state" : null;
  // An IT lock, or a settings file whose intended policy is unknown, turns
  // telemetry off whatever the user chose.
  const policy = deploymentPolicy();
  const disableReason =
    policy.locked || policy.invalid !== undefined
      ? "managed-settings"
      : options.commandOptOut
        ? "--no-telemetry"
        : getEnvDisableReason(options.env) ?? stateReason;

  return {
    enabled: disableReason === null,
    disableReason,
    state: state ?? null,
    stateFile,
    debugMode: isDebugMode(options.env),
  };
}

function getEnvDisableReason(
  env: NodeJS.ProcessEnv = process.env,
): TelemetryDisableReason | null {
  for (const key of ["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"] as const) {
    if (env[key] === "1" || env[key] === "true") return key;
  }
  return null;
}

// Only explicit enable/disable may replace preferences. Another command
// can save its choice between the initial read and ID creation.
function firstInstallId(options: TelemetryOptions, path: string): string | undefined {
  const state = nextTelemetryState(true, options);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    return state.installId;
  } catch {
    const winner = readTelemetryState(options);
    return winner?.enabled ? winner.installId : undefined;
  }
}

function getOrCreateClient(run: ActiveTelemetryRun): TelemetryClient {
  run.client ??=
    run.options.createClient?.() ??
    new PostHogTelemetryClient(
      new PostHog(POSTHOG_KEY, {
        host: POSTHOG_HOST,
      }),
    );
  return run.client;
}

class PostHogTelemetryClient implements TelemetryClient {
  constructor(private readonly client: PostHog) {}

  capture(event: TelemetryEvent): Promise<void> {
    return this.client.captureImmediate(event);
  }

  async flush(timeoutMs: number = DEFAULT_FLUSH_TIMEOUT_MS): Promise<void> {
    await this.client.shutdown(timeoutMs);
  }
}

function writeDebugPayload(
  options: TelemetryOptions,
  event: string,
  distinctId: string,
  properties: Record<string, unknown>,
): void {
  const stderr = options.stderr ?? process.stderr;
  stderr.write(
    `MCPJam telemetry debug: ${JSON.stringify({
      event,
      distinct_id: distinctId,
      properties,
    })}\n`,
  );
}

function getCommandPath(actionCommand: Command): string[] {
  const names: string[] = [];
  let current: Command | null = actionCommand;

  while (current) {
    const name = current.name();
    if (name && name !== "mcpjam") {
      names.unshift(name);
    }
    current = current.parent ?? null;
  }

  return names;
}

function isCommandTelemetryOptedOut(actionCommand: Command): boolean {
  const options = actionCommand.optsWithGlobals() as { telemetry?: unknown };
  return options.telemetry === false;
}

function detectTransport(actionCommand: Command): TelemetryTransport | undefined {
  const options = actionCommand.optsWithGlobals() as Record<string, unknown>;

  if (typeof options.url === "string" && options.url.trim().length > 0) {
    return "http";
  }

  if (typeof options.command === "string" && options.command.trim().length > 0) {
    return "stdio";
  }

  return undefined;
}

function normalizeTelemetryErrorCode(
  value: string | undefined,
  command = "",
): string {
  if (value && (SAFE_ERROR_CODES.has(value) || isEvalRunErrorCode(command, value))) {
    return value;
  }

  if (value === "SERVER_UNREACHABLE") {
    return "NETWORK_ERROR";
  }

  if (value?.includes("AUTH") || value?.includes("UNAUTHORIZED")) {
    return "AUTH_FAILED";
  }

  if (value?.includes("TIMEOUT")) {
    return "TIMEOUT";
  }

  if (value?.includes("TRANSPORT")) {
    return "TRANSPORT_ERROR";
  }

  if (value?.includes("NETWORK") || value?.includes("UNREACHABLE")) {
    return "NETWORK_ERROR";
  }

  if (value?.includes("SERVER")) {
    return "SERVER_ERROR";
  }

  // Keep the historical auth and connection buckets above for wire errors.
  return isV1ErrorCode(value) ? value : "UNKNOWN_ERROR";
}

function isCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.CI ||
      env.GITHUB_ACTIONS ||
      env.GITLAB_CI ||
      env.CIRCLECI ||
      env.BUILDKITE ||
      env.JENKINS_URL ||
      env.JENKINS_HOME ||
      env.VERCEL ||
      env.NETLIFY,
  );
}

function isDebugMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MCPJAM_TELEMETRY_DEBUG === "1";
}

function detectCiName(env: NodeJS.ProcessEnv = process.env): string {
  if (env.GITHUB_ACTIONS) {
    return "github_actions";
  }
  if (env.GITLAB_CI) {
    return "gitlab_ci";
  }
  if (env.CIRCLECI) {
    return "circleci";
  }
  if (env.BUILDKITE) {
    return "buildkite";
  }
  if (env.JENKINS_URL || env.JENKINS_HOME) {
    return "jenkins";
  }
  if (env.VERCEL) {
    return "vercel";
  }
  if (env.NETLIFY) {
    return "netlify";
  }
  return "unknown";
}

function parseTelemetryState(value: unknown): TelemetryState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const payload = value as Record<string, unknown>;
  if (
    payload.version !== TELEMETRY_STATE_VERSION ||
    typeof payload.enabled !== "boolean" ||
    typeof payload.createdAt !== "string" ||
    typeof payload.updatedAt !== "string"
  ) {
    return null;
  }

  if (
    payload.installId !== undefined &&
    (typeof payload.installId !== "string" || !isValidUuid(payload.installId))
  ) {
    return null;
  }

  return {
    version: TELEMETRY_STATE_VERSION,
    enabled: payload.enabled,
    ...(typeof payload.installId === "string"
      ? { installId: payload.installId }
      : {}),
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt,
  };
}

function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function writeTelemetryState(stateFile: string, state: TelemetryState): void {
  mkdirSync(dirname(stateFile), { recursive: true });
  const temporaryPath = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporaryPath, stateFile);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T | void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}
