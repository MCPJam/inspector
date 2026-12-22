// The error classifier matches this prefix. Keep provider output and tool
// diagnostics out of the message sent to chat and telemetry.
export const EMPTY_STEP_SENTINEL =
  "Backend step returned no content (stream error or empty response)";

export const FAILED_TOOL_NO_ANSWER =
  "The tool call failed and the model returned no answer. Check the tool details and try again.";
export const FAILED_TOOL_EMPTY_STEP = `${EMPTY_STEP_SENTINEL} — ${FAILED_TOOL_NO_ANSWER}`;
