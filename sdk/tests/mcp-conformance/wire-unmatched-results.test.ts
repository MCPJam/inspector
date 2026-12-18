/**
 * Which results check 44 counts as "could not be matched to the request they
 * answer" (catalog 44.W3). The recorder marks a response whose id differs
 * from its request's; the check counts those that carry a `result`.
 */

import { describe, expect, it } from "vitest";
import { WireObservationRecorder } from "../../src/mcp-conformance/wire-observations.js";
import type { RawExchange } from "../../src/mcp-conformance/raw-capture.js";
import { unmatchedResults } from "../../src/mcp-conformance/checks/wire.js";

function exchange(requestBody: unknown, responseBody: unknown): RawExchange {
  return {
    request: {
      method: "POST",
      url: "http://localhost/mcp",
      headers: {},
      bodyText: JSON.stringify(requestBody),
      json: requestBody,
    },
    response: {
      status: 200,
      statusText: "OK",
      headers: {},
      bodyText: JSON.stringify(responseBody),
      json: responseBody,
    },
  };
}

function unmatched(requestBody: unknown, responseBody: unknown) {
  const recorder = new WireObservationRecorder();
  recorder.recordExchange(exchange(requestBody, responseBody));
  return unmatchedResults(recorder.observations);
}

describe("results check 44 cannot tie to their request", () => {
  it("counts a result whose id differs from the request's", () => {
    expect(
      unmatched(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: "not-1", result: { tools: [] } }
      )
    ).toEqual([{ origin: "POST tools/list", id: "not-1" }]);
  });

  it("does not count a result that echoed the id of a request with no method", () => {
    // The raw track sends malformed frames on purpose. The id was echoed, so
    // the answer is matched; it just has no method to grade it against.
    expect(
      unmatched(
        { jsonrpc: "2.0", id: 7 },
        { jsonrpc: "2.0", id: 7, result: {} }
      )
    ).toEqual([]);
  });

  it("counts a result that answers a notification", () => {
    // A notification has no id, so a result carrying one matches nothing.
    expect(
      unmatched(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "x", result: {} }
      )
    ).toEqual([{ origin: "POST notifications/initialized", id: "x" }]);
  });

  it("does not count an answer with id null", () => {
    // JSON-RPC: "if there was an error in detecting the id … it MUST be Null".
    expect(
      unmatched(
        { jsonrpc: "2.0", foo: 1 },
        { jsonrpc: "2.0", id: null, result: {} }
      )
    ).toEqual([]);
  });

  it("does not count an unmatched error response", () => {
    // An error has no method-specific definition to miss.
    expect(
      unmatched(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: "not-1", error: { code: -32603, message: "x" } }
      )
    ).toEqual([]);
  });

  it("does not count a matched result", () => {
    expect(
      unmatched(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 1, result: { tools: [] } }
      )
    ).toEqual([]);
  });
});
