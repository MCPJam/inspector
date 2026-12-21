import { expect, it } from "vitest";
import { observeListenStream } from "../../src/mcp-conformance/raw-listen.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

it.each([
  { id: 7, result: {}, expected: "stream-ended" },
  { id: 7, result: { resultType: "input_required" }, expected: "stream-ended" },
  { id: 8, result: { resultType: "complete" }, expected: "stream-ended" },
  { id: 7, result: { resultType: "complete" }, expected: "completed" },
])(
  "grades reply $id with $result as $expected",
  async ({ id, result, expected }) => {
    const serverUrl = "http://localhost/mcp";
    const config = normalizeMCPConformanceConfig({ serverUrl });
    const fetchFn = async () =>
      new Response(
        `data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`,
        {
          headers: { "Content-Type": "text/event-stream" },
        }
      );
    const observed = await observeListenStream(
      { config, serverUrl, fetchFn },
      {
        id: 7,
        filter: { toolsListChanged: true },
        protocolVersion: "2026-07-28",
      }
    );
    expect(observed.outcome).toBe(expected);
  }
);
