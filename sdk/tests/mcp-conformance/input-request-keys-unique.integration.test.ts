/**
 * S500 (`modern-input-request-keys-unique`), 2026-07-28
 * basic/patterns/mrtr.mdx:228: "`inputRequests` keys are server assigned
 * identifiers and **MUST** be unique within the scope of the request."
 *
 * The MRTR fixture's `confirm` tool answers `input_required` with one
 * elicitation under the key `q`. The failing cases rewrite the raw text of
 * that answer to write a key twice, which `JSON.parse` would hide.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { createMrtrFixtureHandler } from "../support/mrtr-fixture.js";

const ID: MCPCheckId = "modern-input-request-keys-unique";
const MODERN = "2026-07-28";
const PROBE = { toolName: "confirm", arguments: { topic: "conformance" } };
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const INPUT_REQUESTS = '"inputRequests":{';
const LOG = {
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level: "info", data: "Working on it" },
};

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

type Json = Record<string, unknown>;

/** Write `entry` (raw `"key":value` text) first in the answer's inputRequests. */
const prepend = (entry: string) => (text: string) =>
  text.replace(INPUT_REQUESTS, `${INPUT_REQUESTS}${entry},`);

/**
 * Run S500 against the MRTR fixture. `rewrite` changes the result of every
 * `tools/call`; `raw` changes the JSON text of its answer; `sse` sends that
 * answer as an SSE frame after a log notification (`before` replaces that
 * notification with other frames); `status` answers everything with that
 * HTTP status and no JSON-RPC body; `refuseHeaders` answers the first
 * `tools/call` with a header refusal (-32020).
 */
async function run(
  options: {
    probe?: typeof PROBE | null;
    /** S500's own tool, sent next to the shared `probe`. */
    ownProbe?: typeof PROBE;
    rewrite?: (result: Json, round: number) => Json;
    raw?: (text: string, round: number) => string;
    sse?: boolean;
    /** The SSE frames sent before the answer, given its JSON text. */
    before?: (text: string) => string[];
    status?: number;
    refuseHeaders?: boolean;
    /** Requests with this method never reach the server. */
    unreachable?: "tools/call" | "server/discover";
    protocolVersion?: string;
    noTools?: boolean;
  } = {}
): Promise<{ check: MCPCheckResult; calls: Json[] }> {
  const handler = createMrtrFixtureHandler();
  const calls: Json[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    ...(options.probe === null
      ? {}
      : { inputRequiredProbe: options.probe ?? PROBE }),
    ...(options.ownProbe ? { inputRequestKeysProbe: options.ownProbe } : {}),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.status) {
        return new Response("Authentication required", {
          status: options.status,
        });
      }
      const method = request.headers.get("Mcp-Method");
      if (method === options.unreachable) {
        throw new TypeError("fetch failed");
      }
      const round = calls.length;
      if (method === "tools/call") {
        const body = await request.clone().json();
        calls.push(body.params);
        if (options.refuseHeaders && round === 0) {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32020, message: "Header mismatch" },
            },
            { status: 400 }
          );
        }
      }
      const response = await handler.fetch(request);
      if (method === "server/discover" && options.noTools) {
        const answer = await response.json();
        delete answer.result.capabilities.tools;
        return Response.json(answer, { headers: response.headers });
      }
      if (method !== "tools/call") return response;
      const answer = await response.json();
      if (answer.result && options.rewrite) {
        answer.result = options.rewrite(answer.result, round);
      }
      const json = JSON.stringify(answer);
      const text = options.raw ? options.raw(json, round) : json;
      if (options.sse) {
        const before = options.before?.(json) ?? [JSON.stringify(LOG)];
        const frames = [...before, text]
          .map((data) => `event: message\ndata: ${data}\n\n`)
          .join("");
        return new Response(frames, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(text, {
        headers: { "content-type": "application/json" },
      });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, calls };
}

const ROOTS = '"q":{"method":"roots/list"}';

/** The same answer, as a reply to another request id. */
const toOtherId = (text: string) =>
  JSON.stringify({ ...JSON.parse(text), id: 9999 });

describe("S500: inputRequests keys are unique", () => {
  it("P1: passes input_required whose inputRequests keys are all different", async () => {
    const { check, calls } = await run();
    expect([verdict(check), check.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(check.details).toMatchObject({
      probedTool: "confirm",
      resultType: "input_required",
      inputRequestKeys: ["q"],
    });
    expect(calls[0]?._meta).toMatchObject({
      [CLIENT_CAPABILITIES]: {
        elicitation: { form: {}, url: {} },
        sampling: { tools: {} },
        roots: {},
      },
    });
  });

  it("passes several different keys", async () => {
    const { check } = await run({
      raw: prepend('"r":{"method":"roots/list"}'),
    });
    expect(verdict(check)).toBe("passed");
    expect(check.details?.inputRequestKeys).toEqual(["r", "q"]);
  });

  it("calls its own inputRequestKeysProbe instead of the shared inputRequiredProbe", async () => {
    const { check, calls } = await run({
      probe: { toolName: "not-this-one", arguments: { topic: "x" } },
      ownProbe: PROBE,
    });
    expect(verdict(check)).toBe("passed");
    expect(calls.map((call) => call.name)).toEqual(["confirm"]);
  });

  it("runs with its own tool alone, with no shared inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null, ownProbe: PROBE });
    expect(verdict(check)).toBe("passed");
    expect(calls.map((call) => call.name)).toEqual(["confirm"]);
  });

  it("F1: fails the same key written twice in a JSON body", async () => {
    const { check } = await run({ raw: prepend(ROOTS) });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      'MCPJam called tool "confirm", declaring elicitation (form and URL), sampling (with tools) and roots. The server answered input_required, and its inputRequests writes the key "q" 2 times. Each key must be used once: a client reading the JSON keeps only one of them, so the other input request is lost.'
    );
    expect(check.details).toMatchObject({
      inputRequestKeys: ["q", "q"],
      repeatedKeys: { q: 2 },
    });
  });

  it("fails the same key written twice in an SSE frame", async () => {
    const { check } = await run({ raw: prepend(ROOTS), sse: true });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.repeatedKeys).toEqual({ q: 2 });
  });

  it("fails one key written twice with different escapes", async () => {
    const { check } = await run({
      raw: prepend('"\\u0071":{"method":"roots/list"}'),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.repeatedKeys).toEqual({ q: 2 });
  });

  it("fails a repeat in the answer after a requestState-only round", async () => {
    const { check, calls } = await run({
      rewrite: (result, round) =>
        round === 0
          ? { resultType: "input_required", requestState: "only-state" }
          : result,
      raw: (text, round) => (round === 1 ? prepend(ROOTS)(text) : text),
    });
    expect(verdict(check)).toBe("failed");
    expect(calls[1]?.requestState).toBe("only-state");
  });

  it("passes a repeated key outside inputRequests", async () => {
    const { check } = await run({
      raw: (text) =>
        text.replace(
          '"requestState":',
          '"requestState":"first","requestState":'
        ),
    });
    expect(verdict(check)).toBe("passed");
  });

  it("passes the same key inside two different input requests", async () => {
    const schema = (name: string) =>
      `{"method":"elicitation/create","params":{"mode":"form","message":"${name}","requestedSchema":{"type":"object","properties":{"name":{"type":"string"}}}}}`;
    const { check } = await run({
      raw: prepend(`"a":${schema("first")},"b":${schema("second")}`),
    });
    expect(verdict(check)).toBe("passed");
    expect(check.details?.inputRequestKeys).toEqual(["a", "b", "q"]);
  });

  it("grades only the SSE reply to its own call's id", async () => {
    const { check } = await run({
      sse: true,
      before: (text) => [prepend(ROOTS)(toOtherId(text))],
    });
    expect(verdict(check)).toBe("passed");
    expect(check.details?.inputRequestKeys).toEqual(["q"]);
  });

  it.each([
    ["id: null", (m: Record<string, unknown>) => ({ ...m, id: null })],
    ["no id", ({ id: _id, ...m }: Record<string, unknown>) => m],
    [
      "another id and no jsonrpc",
      ({ jsonrpc: _v, ...m }: Record<string, unknown>) => ({ ...m, id: 9999 }),
    ],
  ])(
    "does not grade an SSE result with %s before its own reply",
    async (_name, reshape) => {
      const { check } = await run({
        sse: true,
        before: (text) => [
          prepend(ROOTS)(JSON.stringify(reshape(JSON.parse(text)))),
        ],
      });
      expect(verdict(check)).toBe("passed");
      expect(check.details?.inputRequestKeys).toEqual(["q"]);
    }
  );

  it("fails a repeat in its own reply after another id's clean reply", async () => {
    const { check } = await run({
      sse: true,
      before: (text) => [toOtherId(text)],
      raw: prepend(ROOTS),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.repeatedKeys).toEqual({ q: 2 });
  });

  it("could not run, not failed, when the JSON body answers another id", async () => {
    const { check } = await run({
      raw: (text) => prepend(ROOTS)(toOtherId(text)),
    });
    expect(verdict(check)).toBe("could-not-run");
  });

  it("could not run on a header refusal, and calls the tool only once", async () => {
    const { check, calls } = await run({ refuseHeaders: true });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("-32020");
    expect(calls).toHaveLength(1);
  });

  it.each(["tools/call", "server/discover"] as const)(
    "could not run, not failed, when %s cannot reach the server",
    async (unreachable) => {
      const { check } = await run({ unreachable });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("could not be reached");
    }
  );

  it("could not run, as a setup gap, without an inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
    expect(calls).toEqual([]);
  });

  it("could not run, as a setup gap, when the tool completes without asking", async () => {
    const { check } = await run({
      rewrite: () => ({
        resultType: "complete",
        content: [{ type: "text", text: "Hello, Ada!" }],
      }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
  });

  it("S1: is not applicable when the answers carry only requestState", async () => {
    const { check } = await run({
      rewrite: (result) => ({
        resultType: "input_required",
        requestState: String(result.requestState ?? "state"),
      }),
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("only requestState");
  });

  it("is not applicable when the server advertises no tools", async () => {
    const { check, calls } = await run({ noTools: true });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls).toEqual([]);
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check, calls } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(calls).toEqual([]);
    }
  );
});
