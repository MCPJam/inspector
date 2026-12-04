export const COPILOT_APP_HANDOFF = "mcpjam/copilotAppHandoff";

/** An internal host-tool envelope. Only the contained MCP result goes to Copilot. */
export function readCopilotAppHandoff(output: unknown) {
  // A parsed App result always has content, even if the App supplied none.
  if (
    typeof output !== "object" ||
    output === null ||
    !Object.hasOwn(output, COPILOT_APP_HANDOFF) ||
    Object.keys(output).length !== 1
  ) return;
  const handoff: unknown = Reflect.get(output, COPILOT_APP_HANDOFF);
  if (
    typeof handoff === "object" && handoff !== null && "result" in handoff &&
    "queued" in handoff && typeof handoff.queued === "boolean"
  )
    return { result: handoff.result, queued: handoff.queued };
}
