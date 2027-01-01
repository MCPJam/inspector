/**
 * How MCPJam's client reached one server: the identity half of the span
 * fields `describeMcpCall` returns. Taken when a connect completes and kept
 * until the next connect or removal, so a call whose connection dies under it
 * still describes that connection.
 */

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Transport } from "@modelcontextprotocol/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { McpCallSpanFields } from "@mcpjam/evaluators/internal/eval-reporting-types";
import type { ManagedMcpClient } from "./managed-mcp-client.js";
import { isStatelessProtocolVersion } from "./mcp-protocol-version.js";
import type { McpCallWire } from "./tool-call-answers.js";
import type { ToolCallSummary } from "./tool-call-summary.js";
import type { MCPServerConfig } from "./types.js";

export type McpCallTarget = Pick<
  McpCallSpanFields,
  | "mcpProtocolVersion"
  | "mcpTransport"
  | "serverAddress"
  | "serverPort"
  | "mcpSessionHash"
  | "mcpServerName"
  | "mcpServerVersion"
>;

/**
 * What only the manager knows about one call, read after it ends. A later
 * task adds its own per-call facts here as optional members, filled in the
 * manager's private `mcpCallFacts`.
 */
export type McpCallFacts = {
  target: McpCallTarget;
  outputSchemaDeclared: boolean;
  /** Answers from this server since the call started, matched by time. */
  wire: McpCallWire;
  /** The call's requests, user wait and task, when the manager metered it. */
  summary?: ToolCallSummary;
};

/**
 * The function the manager puts on every tool it hands out, as
 * `_mcpCallFacts`. `undefined` when the call never reached a connection (a
 * merged tool whose account was unavailable).
 */
export type McpCallFactsReader = (
  toolCallId: string | undefined,
  startedAt: number
) => McpCallFacts | undefined;

// Server-supplied strings are clipped to the bounds the backend enforces, so
// a long name is shortened rather than dropped there.
function clip(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = [...value]
    .filter((char) => char >= " " && char !== "\u007f")
    .join("")
    .trim();
  return clean ? clean.slice(0, max) : undefined;
}

function urlTarget(url: string): McpCallTarget {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === "https:"
        ? 443
        : parsed.protocol === "http:"
          ? 80
          : undefined;
    const serverAddress = clip(host, 255);
    return serverAddress
      ? { serverAddress, ...(port !== undefined ? { serverPort: port } : {}) }
      : {};
  } catch {
    return {};
  }
}

/**
 * The session id is hashed here, before it can reach a span: the first 16 hex
 * of an unkeyed SHA-256, which a server owner can reproduce from their logs.
 */
export function mcpSessionHash(sessionId: string): string {
  return bytesToHex(sha256(utf8ToBytes(sessionId))).slice(0, 16);
}

/**
 * Where a config sends MCPJam's client: the URL, or the stdio command, args
 * and working directory. Saved with a target and compared again when a call is
 * described, so a re-registration elsewhere (or an edit to the config object
 * the manager holds) never leaves the old server's identity on the new one's
 * calls.
 */
export function mcpDestinationKey(config: MCPServerConfig): string {
  return JSON.stringify(
    "command" in config
      ? ["stdio", config.command, config.args ?? [], config.cwd ?? null]
      : ["http", config.url]
  );
}

/** Without a client (a failed connect), only the config's facts. */
export function mcpCallTarget(input: {
  config: MCPServerConfig;
  client?: ManagedMcpClient;
  transport?: Transport;
}): McpCallTarget {
  const { config, client, transport } = input;
  const stdio = "command" in config;
  const version = clip(client?.getNegotiatedProtocolVersion?.(), 32);
  const server = client?.getServerVersion();
  // Only Streamable HTTP has sessions, and 2026-07-28 removed them.
  const sessionId =
    transport instanceof StreamableHTTPClientTransport &&
    !(version && isStatelessProtocolVersion(version))
      ? transport.sessionId
      : undefined;
  const name = clip(server?.name, 128);
  const serverVersion = clip(server?.version, 64);
  return {
    ...(version ? { mcpProtocolVersion: version } : {}),
    mcpTransport: stdio ? "stdio" : "http",
    ...(stdio ? {} : urlTarget(config.url)),
    ...(sessionId ? { mcpSessionHash: mcpSessionHash(sessionId) } : {}),
    ...(name ? { mcpServerName: name } : {}),
    ...(serverVersion ? { mcpServerVersion: serverVersion } : {}),
  };
}
