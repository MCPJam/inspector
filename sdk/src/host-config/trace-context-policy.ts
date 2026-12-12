/**
 * Whether MCPJam's own engines send W3C `traceparent` on a host's tool calls:
 * `hostConfig.mcpProfile.extensions["com.mcpjam/trace-context"]`.
 *
 * MCPJam policy, never advertised to a server, like `com.mcpjam/events`. It
 * follows the product a client emulates: VS Code and Goose send trace
 * context on tool calls, so their templates save `{ toolCalls: true }`, as
 * does MCPJam's own, which emulates no product. Other clients do not.
 *
 *  - Only an explicit `{ toolCalls: true }` sends. Absent, `false` and an
 *    unreadable value send nothing, so a client saved before the setting
 *    existed keeps the bytes it always sent.
 *  - A vendor harness (`agentLoop` or `harness`) never sends: the vendor's own
 *    client makes the calls.
 *  - No host at all is MCPJam (built-in), which sends.
 *
 * Read from the host the server resolved, never from a request body: whoever
 * owns the body must not be able to turn sending on. The client's MCP Apps
 * style plays no part.
 */

export const MCPJAM_TRACE_CONTEXT_EXTENSION_ID =
  "com.mcpjam/trace-context" as const;

/**
 * The parts of a host config this module reads, loosely typed so a resolved
 * runtime config passes as it is. A vendor harness is any truthy `harness` or
 * `agentLoop`: it fails closed.
 */
export interface TraceContextHost {
  mcpProfile?: unknown;
  harness?: unknown;
  agentLoop?: unknown;
}

type TraceContextHostSetting =
  | { kind: "unset" }
  | { kind: "valid"; toolCalls: boolean }
  | { kind: "invalid" };

/** A plain JSON object, so an exotic value fails closed (see tasks-policy). */
function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The saved setting as stored, before the harness rule. Unset and invalid
 * both send nothing; they stay apart for the editor that will show them.
 */
function readTraceContextHostSetting(
  host: TraceContextHost | null | undefined
): TraceContextHostSetting {
  const mcpProfile = host?.mcpProfile;
  if (mcpProfile === undefined || mcpProfile === null) return { kind: "unset" };
  if (!isRecord(mcpProfile)) return { kind: "invalid" };
  const extensions = mcpProfile.extensions;
  if (extensions === undefined) return { kind: "unset" };
  if (!isRecord(extensions)) return { kind: "invalid" };
  if (
    !Object.prototype.hasOwnProperty.call(
      extensions,
      MCPJAM_TRACE_CONTEXT_EXTENSION_ID
    )
  ) {
    return { kind: "unset" };
  }
  const entry = extensions[MCPJAM_TRACE_CONTEXT_EXTENSION_ID];
  if (!isRecord(entry)) return { kind: "invalid" };
  const keys = Object.keys(entry);
  if (keys.length !== 1 || keys[0] !== "toolCalls") return { kind: "invalid" };
  return typeof entry.toolCalls === "boolean"
    ? { kind: "valid", toolCalls: entry.toolCalls }
    : { kind: "invalid" };
}

/**
 * Whether MCPJam's engines send `traceparent` on this host's tool calls.
 * `null` / `undefined` is MCPJam (built-in), which does.
 */
export function resolveHostTraceContext(
  host: TraceContextHost | null | undefined
): { toolCalls: boolean } {
  if (!host) return { toolCalls: true };
  if (host.agentLoop || host.harness) return { toolCalls: false };
  const setting = readTraceContextHostSetting(host);
  return { toolCalls: setting.kind === "valid" && setting.toolCalls };
}
