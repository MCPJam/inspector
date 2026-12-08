/**
 * The mismatched Mcp-Param header check's own tool call (S124), kept apart so
 * the shared settings module only wires it in.
 *
 * The check calls one tool once, with one Mcp-Param header changed. Its tool
 * call is saved with the server, like `loggingCapabilityProbe`, and a run
 * sends it only when the check itself runs.
 */
import type { MCPCheckId } from "@mcpjam/sdk/browser";
import type { ConformanceProbe } from "./conformance-settings";

/** S124: calls its own tool once, with one Mcp-Param header changed. */
export const PARAM_HEADER_MISMATCH_REJECTED_CHECK: MCPCheckId =
  "modern-param-header-mismatch-rejected";

/** The one setting this check owns. */
export interface Probes {
  /**
   * A tool with an `x-mcp-header` argument, and a value for that argument.
   * Saved with the server in Convex, never in browser storage.
   */
  paramHeaderMismatchRejectedProbe?: ConformanceProbe;
}

/** The setting as an object to spread: empty when there is no tool call. */
export function field(probe: ConformanceProbe | undefined): Probes {
  return probe ? { paramHeaderMismatchRejectedProbe: probe } : {};
}

/** What a run sends: the tool call, when it names a tool and the check runs. */
export function forRun(
  probes: Probes,
  runs: (id: MCPCheckId) => boolean,
): Probes {
  const probe = probes.paramHeaderMismatchRejectedProbe;
  return field(
    probe?.toolName.trim() && runs(PARAM_HEADER_MISMATCH_REJECTED_CHECK)
      ? probe
      : undefined,
  );
}

/** What stays after a run: the draft's tool call if the check ran, else the saved one. */
export function afterRun(
  draft: Probes,
  saved: Probes,
  ran: (id: MCPCheckId) => boolean,
): Probes {
  const from = ran(PARAM_HEADER_MISMATCH_REJECTED_CHECK) ? draft : saved;
  return field(from.paramHeaderMismatchRejectedProbe);
}
