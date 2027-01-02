/**
 * Stored on a Swarm session whose MCP request waited too long in MCPJam's own
 * request queue and was never sent.
 */
export const MCP_QUEUE_WAIT_EXHAUSTED_CODE = "mcp_queue_wait_exhausted";

/**
 * What the queue throws. The SDK flattens it into a longer connection error, so
 * this sentence is the only signal that survives to the code that classifies
 * the failure.
 */
export const MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE =
  "The request was not sent because the MCP server wait exceeded the request budget.";

export function isMcpQueueWaitExhausted(text: string): boolean {
  return text.includes(MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE);
}

export function describeMcpQueueWait(text: string) {
  const probe =
    text.includes("Version negotiation probe failed") ||
    text.startsWith("The connection check timed out");
  const subject = probe ? "The connection check" : "A request";
  const cause = `${subject} timed out in MCPJam's request queue before we could send it to the server.`;
  return {
    cause,
    message: `${cause} Run fewer goals at once so fewer requests compete for a spot in the queue.`,
    diagnostic: probe
      ? `Version negotiation probe failed: ${MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE}`
      : MCP_QUEUE_WAIT_EXHAUSTED_SENTENCE,
  };
}
