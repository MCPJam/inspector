/**
 * The client rules that the rubric lists for every raw probe. A probe breaks
 * one thing on purpose and must keep these. The rule texts are in
 * `tests/client-rules/rules.ts`.
 */
import { expect, it } from "vitest";
import type { EventsRuleCheckId } from "../../src/events-conformance/rule-checks.js";
import {
  judgeOneMessage,
  rpcOf,
  type WireRequest,
} from "../client-rules/harness.js";
import { FIXTURE_EVENT_NAME } from "./dual-era-events.js";
import { runRulesOnFixture } from "./events-rule-run.js";

const VERSION = "2026-07-28";
const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

export const paramsOf = (request: WireRequest) => rpcOf(request)?.params ?? {};
export const methodOf = (request: WireRequest) => rpcOf(request)?.method;
export const sendsLogin = (request: WireRequest) =>
  request.headers.authorization !== undefined;

/** The requests that name an event, which every raw probe does. */
const namingAnEvent = (requests: readonly WireRequest[]) =>
  requests.filter((request) => paramsOf(request).name === FIXTURE_EVENT_NAME);

/** Requests by connection: only a check's second one sends no login. */
function byConnection(requests: readonly WireRequest[]): WireRequest[][] {
  return [true, false]
    .map((login) => requests.filter((sent) => sendsLogin(sent) === login))
    .filter((sent) => sent.length > 0);
}

/** `wire` holds what a run of the check sent, once the tests start. */
export function itKeepsTheClientRules(
  id: EventsRuleCheckId,
  wire: readonly WireRequest[]
): void {
  it("C029, C022, C064: one JSON-RPC request per POST, with a usable id", () => {
    for (const request of wire) {
      expect(request.httpMethod).toBe("POST");
      expect(judgeOneMessage(request, false)).toBeUndefined();
      const rpc = rpcOf(request)!;
      if (rpc.hasId) expect(["string", "number"]).toContain(typeof rpc.id);
    }
  });

  it("C065: no id is used twice on one connection", () => {
    for (const requests of byConnection(wire)) {
      const ids = requests
        .map((request) => rpcOf(request)!)
        .filter((rpc) => rpc.hasId)
        .map((rpc) => rpc.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("C033, C034, C048: the request headers name the version, method and event", () => {
    const requests = namingAnEvent(wire);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.headers).toMatchObject({
        "mcp-protocol-version": VERSION,
        "mcp-method": methodOf(request),
        "mcp-name": FIXTURE_EVENT_NAME,
      });
    }
  });

  it("C066, C067: no request declares roots or sampling", () => {
    for (const request of namingAnEvent(wire)) {
      const meta = paramsOf(request)._meta as Record<string, object>;
      expect(meta[CAPABILITIES]).toBeDefined();
      expect(Object.keys(meta[CAPABILITIES]!)).not.toContain("roots");
      expect(Object.keys(meta[CAPABILITIES]!)).not.toContain("sampling");
    }
  });

  it("C201: events/list comes before any other events request", () => {
    for (const requests of byConnection(wire)) {
      const events = requests
        .map(methodOf)
        .filter((method) => method?.startsWith("events/"));
      expect(events[0]).toBe("events/list");
    }
  });

  it("C202: sends no events request to a server without Events", async () => {
    const sent: WireRequest[] = [];
    await runRulesOnFixture({
      query: "?off=events",
      sent,
      config: { checkIds: [id] },
    });
    expect(
      sent.map(methodOf).filter((method) => method?.startsWith("events/"))
    ).toEqual([]);
  });
}
