/**
 * The options a web client eval turn's caller hands through `runAssistantTurn`
 * to the harness turn: its evidence, its held page and its video.
 */
import type { MCPJamHandlerOptions } from "./mcpjam-stream-handler.js";

export type WebTurnOptions = Pick<
  MCPJamHandlerOptions,
  "onWebTurnEvidence" | "onWebTurnHeld" | "onWebTurnVideo"
>;

/** The ones set, to forward as they are. */
export function webTurnOptions(options: WebTurnOptions): WebTurnOptions {
  return {
    ...(options.onWebTurnEvidence
      ? { onWebTurnEvidence: options.onWebTurnEvidence }
      : {}),
    ...(options.onWebTurnHeld ? { onWebTurnHeld: options.onWebTurnHeld } : {}),
    ...(options.onWebTurnVideo
      ? { onWebTurnVideo: options.onWebTurnVideo }
      : {}),
  };
}
