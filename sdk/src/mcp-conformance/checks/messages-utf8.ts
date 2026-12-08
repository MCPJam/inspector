import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import { isMissingInputCheck } from "../../conformance-input.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { WireObservationRecorder } from "../wire-observations.js";
import { couldNotRunResult, failedResult, passedResult } from "./helpers.js";

const ID = "messages-utf8-encoded";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

// All four revisions, basic/transports. Selecting this check alone still
// opens the normal client connection and reads the server's lists.
export const UTF8_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run({ recorder }) {
    if (!recorder?.size) {
      return couldNotRunResult(
        metadata,
        "No JSON-RPC reply was available to check."
      );
    }
    return withRecordedUtf8(passedResult(metadata, 0), recorder);
  },
};

// A later check may have received bad bytes too. An unrelated connection
// failure without byte evidence cannot establish an encoding violation.
export function withRecordedUtf8(
  check: MCPCheckResult,
  recorder: WireObservationRecorder
): MCPCheckResult {
  if (check.id !== ID || isMissingInputCheck(check)) return check;
  const method = recorder.invalidUtf8On;
  if (method) {
    return failedResult(
      metadata,
      check.durationMs,
      `The server sent invalid UTF-8 in its reply to ${method}.`,
      { method }
    );
  }
  return check.status === "failed"
    ? couldNotRunResult(
        metadata,
        check.error?.message ?? "Could not connect to the server."
      )
    : check;
}
