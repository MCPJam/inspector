/**
 * The `caniuse_mcp.tool_call` log event: one per tool call on the anonymous
 * `/mcp` endpoint of caniuse.dev. `invalid_input` is a slug, client or slice
 * the catalog doesn't have; `error` is a lookup that broke, so it is ours.
 * Never carries what the caller asked for. The telemetry catalog reads
 * payloads in this folder as it reads `log-events.ts`, so these fields reach
 * the log row.
 */
export type CaniuseMcpToolCallEvent = {
  tool: "list_clients" | "search_capabilities" | "get_support";
  outcome: "ok" | "invalid_input" | "error";
  catalogSource?: "live" | "bundled";
  durationMs: number;
};
