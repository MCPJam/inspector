/**
 * The trigger for `mcpjam events conformance`: how the run causes the server to
 * publish an event so the delivery checks have something to observe.
 *
 * Two mutually exclusive kinds:
 *   - `--trigger-tool`: call an MCP tool on the server under test.
 *   - `--trigger-url`: POST to a URL. For servers that publish events from
 *     upstream (an order placed, a webhook received) and have no tool for it.
 *
 * A failed trigger warns and rejects so the SDK records an uncertain outcome.
 *
 * The flags are parsed once, before connecting ({@link parseConformanceTrigger}),
 * because `-` (stdin) can be read only once per process. The result is bound to
 * the connection later ({@link buildConformanceTrigger}).
 */

import type { EventsConformanceTrigger, MCPClientManager } from "@mcpjam/sdk";
import { usageError } from "./output.js";
import { parseHeadersOption, parseJsonRecord } from "./server-config.js";

/** Bound on the trigger POST so a hung endpoint cannot stall the run. */
export const TRIGGER_URL_TIMEOUT_MS = 10_000;

export interface ConformanceTriggerOptions {
  triggerWait?: boolean;
  triggerTool?: string;
  triggerArgs?: string;
  triggerUrl?: string;
  triggerBody?: string;
  /** Repeatable `"Name: value"` entries for the `--trigger-url` request. */
  triggerHeader?: string[];
}

export interface ConformanceTriggerContext {
  status: (message: string) => void;
  warn: (message: string) => void;
}

export type ConformanceTriggerFn = (
  eventName: string,
  args?: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<void>;

/** The trigger flags after validation and JSON parsing. */
export type ConformanceTriggerPlan =
  | { kind: "wait" }
  | { kind: "tool"; name: string; args: Record<string, unknown> }
  | { kind: "url"; url: URL; body?: string; bodyRecord?: Record<string, unknown>; headers: Headers };

/**
 * Validate and parse the trigger flags. Call once, before connecting: bad
 * flags are usage errors, and stdin / `@file` inputs are read here, not again.
 */
export function parseConformanceTrigger(
  options: ConformanceTriggerOptions,
): ConformanceTriggerPlan | undefined {
  if (options.triggerWait && (options.triggerTool !== undefined || options.triggerUrl !== undefined)) {
    throw usageError("--trigger-wait cannot be combined with --trigger-tool or --trigger-url.");
  }
  if (options.triggerWait) {
    if (options.triggerArgs !== undefined) {
      throw usageError("--trigger-args requires --trigger-tool.");
    }
    if (options.triggerBody !== undefined) {
      throw usageError("--trigger-body requires --trigger-url.");
    }
    if (options.triggerHeader?.length) {
      throw usageError("--trigger-header requires --trigger-url.");
    }
    return { kind: "wait" };
  }
  if (options.triggerUrl === "") {
    // Usually an unset variable (--trigger-url "$URL"): ignoring it would run
    // with no trigger and report the delivery checks as could-not-run.
    throw usageError("--trigger-url must not be empty.");
  }
  if (options.triggerTool !== undefined && options.triggerUrl !== undefined) {
    throw usageError("--trigger-tool and --trigger-url are mutually exclusive.");
  }
  if (options.triggerArgs !== undefined && !options.triggerTool) {
    throw usageError("--trigger-args requires --trigger-tool.");
  }
  if (options.triggerBody !== undefined && options.triggerUrl === undefined) {
    throw usageError("--trigger-body requires --trigger-url.");
  }
  if (options.triggerHeader?.length && options.triggerUrl === undefined) {
    throw usageError("--trigger-header requires --trigger-url.");
  }
  if (options.triggerUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(options.triggerUrl);
    } catch {
      // The raw value is not echoed: it may carry credentials or a token.
      throw usageError("--trigger-url is not a valid URL.");
    }
    // Plain http is allowed: the trigger is often a local dev endpoint.
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw usageError(`--trigger-url must be an http or https URL (got ${url.protocol}//).`);
    }
    if (url.username || url.password) {
      throw usageError(
        "--trigger-url must not contain a username or password. To authenticate the trigger request, use --trigger-header.",
      );
    }
    const record = parseJsonRecord(options.triggerBody, "--trigger-body");
    const body = record ? JSON.stringify(record) : undefined;
    const headers = parseTriggerHeaders(options.triggerHeader);
    // A JSON body defaults to a JSON content type, but a user's content-type
    // wins: `Headers` is case-insensitive, so there is never a second one.
    if (body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return {
      kind: "url",
      url,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(record !== undefined ? { bodyRecord: record } : {}),
    };
  }
  if (options.triggerTool) {
    return {
      kind: "tool",
      name: options.triggerTool,
      args: parseJsonRecord(options.triggerArgs, "--trigger-args") ?? {},
    };
  }
  return undefined;
}

/**
 * Parse the `--trigger-header` entries with the CLI's shared `--header` parser.
 * That parser quotes the whole entry in its error, and the value is usually a
 * credential, so a bad entry is reported by position only.
 */
function parseTriggerHeaders(entries: string[] | undefined): Headers {
  const headers = new Headers();
  (entries ?? []).forEach((entry, index) => {
    const position = `--trigger-header (entry ${index + 1})`;
    let parsed: Record<string, string> | undefined;
    try {
      parsed = parseHeadersOption([entry]);
    } catch {
      throw usageError(`${position} is not valid. Expected the format "Name: value".`);
    }
    for (const [name, value] of Object.entries(parsed ?? {})) {
      try {
        // Rejects names or values HTTP cannot carry, such as a newline. `set`,
        // not `append`: a repeated name replaces the earlier one, as with --header.
        headers.set(name, value);
      } catch {
        throw usageError(`${position} has a header name or value that is not valid in an HTTP request.`);
      }
    }
  });
  return headers;
}

/**
 * The URL for messages: origin only. The path can carry a token as well as the
 * query (deploy hooks, `/hooks/<token>`), and these lines are printed on every
 * run, often into CI logs.
 */
function describeUrl(url: URL): string {
  return url.origin;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why a fetch failed, without its message: undici puts the full request URL
 * (credentials and query included) in the message. The error name and the
 * `cause.code` (ECONNREFUSED, ENOTFOUND, ...) say what went wrong safely.
 */
function describeFetchFailure(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === "TimeoutError") {
    return `timed out after ${timeoutMs}ms`;
  }
  const name = error instanceof Error ? error.name : "Error";
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  return code ? `${name} (${code})` : name;
}

export interface ConformanceTriggerSettings {
  /** Bound on the trigger POST. Default {@link TRIGGER_URL_TIMEOUT_MS}; tests shorten it. */
  timeoutMs?: number;
}

/** Convert a parsed CLI trigger plan into the SDK runner's structured trigger. */
export function toSdkConformanceTrigger(
  plan: ConformanceTriggerPlan | undefined,
): EventsConformanceTrigger | undefined {
  if (!plan) return undefined;
  if (plan.kind === "wait") return { kind: "wait" };
  if (plan.kind === "tool") {
    return { kind: "tool", toolName: plan.name, arguments: plan.args };
  }
  const headers: Record<string, string> = {};
  plan.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return {
    kind: "url",
    url: plan.url.toString(),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(plan.bodyRecord !== undefined ? { body: plan.bodyRecord } : {}),
    timeoutMs: TRIGGER_URL_TIMEOUT_MS,
  };
}

/** Bind a parsed trigger to the connection, as the runner's `triggerEvent`. */
export function buildConformanceTrigger(
  plan: ConformanceTriggerPlan | undefined,
  ctx: ConformanceTriggerContext,
  connection: { manager: MCPClientManager; serverId: string },
  settings: ConformanceTriggerSettings = {},
): ConformanceTriggerFn | undefined {
  const failed = (message: string): never => {
    ctx.warn(`Warning: ${message}`);
    throw new Error(message);
  };
  if (plan?.kind === "tool") {
    const { name: tool, args } = plan;
    const { manager, serverId } = connection;
    return async (eventName, _args, signal) => {
      ctx.status(`Triggering ${eventName} with tool ${tool}...`);
      let outcome;
      try {
        outcome = await manager.executeTool(serverId, tool, args, {
          request: { signal },
          respectCancellationPolicy: true,
        });
      } catch (error) {
        signal?.throwIfAborted();
        return failed(`--trigger-tool ${tool} failed: ${errorMessage(error)}`);
      }
      if (outcome?.isError === true) return failed(`--trigger-tool ${tool} returned isError: true.`);
    };
  }
  if (plan?.kind === "url") {
    const { url, body, headers } = plan;
    const label = describeUrl(url);
    const timeoutMs = settings.timeoutMs ?? TRIGGER_URL_TIMEOUT_MS;
    return async (eventName, _args, signal) => {
      ctx.status(`Triggering ${eventName} with POST ${label}...`);
      let response: Response;
      try {
        const timeout = AbortSignal.timeout(timeoutMs);
        response = await fetch(url, {
          method: "POST",
          headers,
          ...(body !== undefined ? { body } : {}),
          // A redirect would turn the POST into a GET without the body (301,
          // 302, 303) or re-send the body to another URL (307, 308), and either
          // would look like a successful trigger.
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (error) {
        signal?.throwIfAborted();
        return failed(`--trigger-url ${label} failed: ${describeFetchFailure(error, timeoutMs)}`);
      }
      // Release the connection without reading the possibly sensitive body.
      try {
        await response.body?.cancel();
      } catch (error) {
        ctx.status(`Could not release the --trigger-url response: ${describeFetchFailure(error, timeoutMs)}`);
      }
      if (!response.ok) {
        const hint = response.status >= 300 && response.status < 400
          ? " The trigger does not follow redirects. Pass the final URL."
          : "";
        return failed(`--trigger-url ${label} returned HTTP ${response.status}.${hint}`);
      }
    };
  }
  return undefined;
}
