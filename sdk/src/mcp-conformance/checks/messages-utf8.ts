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
    return gradeUtf8(recorder);
  },
};

// The connection guard may skip a check after a timeout. Judge the replies
// already received and those that arrived later, preserving setup gaps.
export function withRecordedUtf8(
  check: MCPCheckResult,
  recorder: WireObservationRecorder
): MCPCheckResult {
  if (check.id !== ID || isMissingInputCheck(check)) return check;
  return gradeUtf8(recorder, check.durationMs);
}

function gradeUtf8(
  recorder: WireObservationRecorder | undefined,
  durationMs = 0
): MCPCheckResult {
  const method = recorder?.invalidUtf8On;
  if (method) {
    return failedResult(
      metadata,
      durationMs,
      `The server sent invalid UTF-8 in its reply to ${method}.`,
      { method }
    );
  }
  return recorder?.hasUtf8Reply
    ? passedResult(metadata, durationMs)
    : couldNotRunResult(metadata, "No JSON-RPC reply was available to check.");
}
