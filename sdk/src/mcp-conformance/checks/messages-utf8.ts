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

// "JSON-RPC messages **MUST** be UTF-8 encoded."
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports
// Same rule in all four revisions. Selecting this check alone still
// opens the normal client connection and reads the server's lists.
export const UTF8_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  async run({ recorder }) {
    return gradeUtf8(recorder);
  },
};

const NO_REPLY = "No JSON-RPC reply was available to check.";

// The connection guard may skip a check after a timeout. Judge the replies
// already received and those that arrived later, preserving setup gaps.
// A failed connect is different: this check may be the one that reports it.
// Only bad bytes may replace that error, and it never becomes a pass.
export function withRecordedUtf8(
  check: MCPCheckResult,
  recorder: WireObservationRecorder,
  connected: boolean
): MCPCheckResult {
  if (check.id !== ID || isMissingInputCheck(check)) return check;
  if (connected || recorder.invalidUtf8On) {
    return gradeUtf8(recorder, check.durationMs);
  }
  return check.status === "failed"
    ? couldNotRunResult(
        metadata,
        check.error?.message ?? NO_REPLY,
        check.details
      )
    : check;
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
    : couldNotRunResult(metadata, NO_REPLY);
}
