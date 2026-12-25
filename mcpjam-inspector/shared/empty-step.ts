/**
 * The sentence every empty-step failure opens with, verbatim.
 *
 * This family is classified BY TEXT: `describe.ts`'s inspector-sentinel sniff
 * matches it to `provider/empty_response` ("The model returned no response, so
 * the turn could not complete"), and the eval runner's own fallback in
 * `drive-hosted-eval-turn.ts` emits the identical sentence when the engine
 * reported nothing structured. So detail is APPENDED to this prefix, never
 * substituted for it — a message that explains itself must stay classifiable.
 */
export const EMPTY_STEP_SENTINEL =
  "Backend step returned no content (stream error or empty response)";

// Keep raw tool diagnostics and model reasoning out of chat errors and telemetry.
export const FAILED_TOOL_NO_ANSWER =
  "The tool call failed and the model returned no answer. Check the tool details.";
export const FAILED_TOOL_EMPTY_STEP = `${EMPTY_STEP_SENTINEL} — ${FAILED_TOOL_NO_ANSWER}`;
