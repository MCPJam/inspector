/**
 * The trigger for `mcpjam events conformance`: how the run causes the server to
 * publish an event so the delivery checks have something to observe.
 *
 * Two mutually exclusive kinds:
 *   - `--trigger-tool`: call an MCP tool on the server under test.
 *   - `--trigger-url`: POST to a URL. For servers that publish events from
 *     upstream (an order placed, a webhook received) and have no tool for it.
 *
 * Either way a failed trigger warns and returns; the runner then reports the
 * delivery checks as could-not-run instead of the CLI crashing.
 */

import type { MCPClientManager } from "@mcpjam/sdk";
import { usageError } from "./output.js";
import { parseJsonRecord } from "./server-config.js";

/** Bound on the trigger POST so a hung endpoint cannot stall the run. */
export const TRIGGER_URL_TIMEOUT_MS = 10_000;

export interface ConformanceTriggerOptions {
  triggerTool?: string;
  triggerArgs?: string;
  triggerUrl?: string;
  triggerBody?: string;
}

export interface ConformanceTriggerContext {
  status: (message: string) => void;
  warn: (message: string) => void;
}

export type ConformanceTriggerFn = (eventName: string) => Promise<void>;

interface ValidatedTrigger {
  tool?: { name: string; args: Record<string, unknown> };
  url?: { url: URL; body?: string };
}

/** Validate the trigger flags before any connection is made. */
function validateConformanceTrigger(options: ConformanceTriggerOptions): ValidatedTrigger {
  if (options.triggerTool && options.triggerUrl) {
    throw usageError("--trigger-tool and --trigger-url are mutually exclusive.");
  }
  if (options.triggerArgs !== undefined && !options.triggerTool) {
    throw usageError("--trigger-args requires --trigger-tool.");
  }
  if (options.triggerBody !== undefined && !options.triggerUrl) {
    throw usageError("--trigger-body requires --trigger-url.");
  }
  if (options.triggerUrl) {
    let url: URL;
    try {
      url = new URL(options.triggerUrl);
    } catch {
      throw usageError(`--trigger-url is not a valid URL: ${options.triggerUrl}`);
    }
    // Plain http is allowed: the trigger is often a local dev endpoint.
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw usageError(`--trigger-url must be an http or https URL (got ${url.protocol}//).`);
    }
    const record = parseJsonRecord(options.triggerBody, "--trigger-body");
    return { url: { url, ...(record ? { body: JSON.stringify(record) } : {}) } };
  }
  if (options.triggerTool) {
    return {
      tool: {
        name: options.triggerTool,
        args: parseJsonRecord(options.triggerArgs, "--trigger-args") ?? {},
      },
    };
  }
  return {};
}

/** The URL for messages: origin and path only, since a query can carry a token. */
function describeUrl(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Return the runner's `triggerEvent` for the trigger flags, or undefined when
 * neither is set. Throws a usage error on bad flags; call
 * {@link assertConformanceTriggerOptions} first to fail before connecting.
 */
export function buildConformanceTrigger(
  options: ConformanceTriggerOptions,
  ctx: ConformanceTriggerContext,
  connection: { manager: MCPClientManager; serverId: string },
): ConformanceTriggerFn | undefined {
  const trigger = validateConformanceTrigger(options);
  if (trigger.tool) {
    const { name: tool, args } = trigger.tool;
    const { manager, serverId } = connection;
    return async (eventName) => {
      ctx.status(`Triggering ${eventName} with tool ${tool}...`);
      try {
        const outcome = (await manager.executeTool(serverId, tool, args as never)) as {
          isError?: unknown;
        };
        if (outcome?.isError === true) {
          ctx.warn(`Warning: --trigger-tool ${tool} returned isError: true.`);
        }
      } catch (error) {
        ctx.warn(`Warning: --trigger-tool ${tool} failed: ${errorMessage(error)}`);
      }
    };
  }
  if (trigger.url) {
    const { url, body } = trigger.url;
    const label = describeUrl(url);
    return async (eventName) => {
      ctx.status(`Triggering ${eventName} with POST ${label}...`);
      try {
        const response = await fetch(url, {
          method: "POST",
          ...(body !== undefined
            ? { headers: { "content-type": "application/json" }, body }
            : {}),
          signal: AbortSignal.timeout(TRIGGER_URL_TIMEOUT_MS),
        });
        // Drain without reading into output: bodies can carry secrets.
        await response.body?.cancel();
        if (!response.ok) {
          ctx.warn(`Warning: --trigger-url ${label} returned HTTP ${response.status}.`);
        }
      } catch (error) {
        const reason =
          error instanceof Error && error.name === "TimeoutError"
            ? `timed out after ${TRIGGER_URL_TIMEOUT_MS}ms`
            : errorMessage(error);
        ctx.warn(`Warning: --trigger-url ${label} failed: ${reason}`);
      }
    };
  }
  return undefined;
}

/** Validate the flags only, so a bad flag is a usage error before any connection. */
export function assertConformanceTriggerOptions(options: ConformanceTriggerOptions): void {
  validateConformanceTrigger(options);
}
