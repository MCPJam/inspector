/**
 * The raw requests of events-3 and events-4, read off the wire.
 *
 * They break one thing on purpose: `cursor` is left out (client rule C203).
 * The first tests hold them to the Lean probe model, the next one to MCPJam's
 * normal client, and the last ones to the client rules the rubric lists for
 * raw probes, whose texts are in `tests/client-rules/rules.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { decodeWebhookSecret } from "../../src/mcp-client-manager/events-ext.js";
import {
  judgeOneMessage,
  rpcOf,
  type WireRequest,
} from "../client-rules/harness.js";
import { FIXTURE_EVENT_NAME } from "../support/dual-era-events.js";
import {
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";
import { LeanCursorProbes } from "../verification/events-rule-table.js";
import { loadFixtureTable } from "../verification/lean-table.js";

const TRUSTED = "?eventsCaller=trusted";
const EVENT = { name: FIXTURE_EVENT_NAME, arguments: {} };
const VERSION = "2026-07-28";
const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

/** Every request each check sent, and the normal client's for comparison. */
const wire: Record<"events-3" | "events-4" | "normal", WireRequest[]> = {
  "events-3": [],
  "events-4": [],
  normal: [],
};

beforeAll(async () => {
  await Promise.all([
    ...(["events-3", "events-4"] as const).map((id) =>
      runRulesOnFixture({
        query: TRUSTED,
        sent: wire[id],
        config: { checkIds: [id] },
      })
    ),
    withEventsFixture(
      { query: TRUSTED, sent: wire.normal },
      async ({ manager, serverId, receiver }) => {
        const slot = await receiver!.allocateSlot({
          logicalSubscriptionId: "normal",
          idempotencyKey: "normal",
        });
        const params = { ...EVENT, cursor: null };
        await manager.pollServerEvents(serverId, params);
        await manager.subscribeServerEvents(serverId, {
          ...params,
          delivery: { url: slot.callbackUrl, secret: slot.secret! },
        });
        const controller = new AbortController();
        const stream = manager.openEventsStream(serverId, params, {
          signal: controller.signal,
          timeout: 5_000,
          onRequestId: () => controller.abort(),
          onRequestStreamEnd: () => {},
        });
        await expect(stream).rejects.toThrow();
      }
    ),
  ]);
}, 40_000);

const paramsOf = (request: WireRequest) => rpcOf(request)?.params ?? {};
const methodOf = (request: WireRequest) => rpcOf(request)?.method;

/** A request as the Lean model describes it. */
function described(request: WireRequest) {
  const { _meta, cursor, ...rest } = paramsOf(request);
  return {
    method: methodOf(request),
    params: Object.keys(rest).sort(),
    cursor: cursor === undefined ? "absent" : cursor === null ? "null" : "set",
  };
}

/** What may differ between two sends of one request. */
function normalized(request: WireRequest) {
  const { cursor, delivery, ...params } = paramsOf(request);
  const { "content-length": _length, ...headers } = request.headers;
  return {
    headers,
    params: {
      ...params,
      ...(delivery
        ? { delivery: { ...delivery, url: "<url>", secret: "<secret>" } }
        : {}),
    },
  };
}

const starting = (requests: readonly WireRequest[]) =>
  requests.filter(
    (request) =>
      ["events/poll", "events/stream", "events/subscribe"].includes(
        methodOf(request) ?? ""
      ) && described(request).cursor !== "set"
  );
const probes = (requests: readonly WireRequest[]) =>
  starting(requests).filter(
    (request) => described(request).cursor === "absent"
  );

describe.each(["events-3", "events-4"] as const)("%s", (id) => {
  const model = loadFixtureTable(
    `${id}.json`,
    z.object({ probes: LeanCursorProbes })
  ).probes;

  it("sends the control and the probe of the Lean model in every mode", () => {
    const sent = starting(wire[id]).map(described);
    for (const { control, probe } of model) {
      expect(sent).toContainEqual(control);
      expect(sent).toContainEqual(probe);
    }
    const allowed = model.flatMap(({ control, probe }) => [control, probe]);
    for (const request of sent) expect(allowed).toContainEqual(request);
  });

  it("differs from the normal client's request only by the cursor", () => {
    for (const { control } of model) {
      const normal = wire.normal.find(
        (request) => methodOf(request) === control.method
      );
      expect(described(normal!)).toEqual(control);
      for (const request of starting(wire[id])) {
        if (methodOf(request) !== control.method) continue;
        expect(normalized(request)).toEqual(normalized(normal!));
      }
    }
  });

  it("C029, C022, C064: one JSON-RPC request per POST, with a usable id", () => {
    for (const request of wire[id]) {
      expect(request.httpMethod).toBe("POST");
      expect(judgeOneMessage(request, false)).toBeUndefined();
      const rpc = rpcOf(request)!;
      if (rpc.hasId) expect(["string", "number"]).toContain(typeof rpc.id);
    }
  });

  it("C065: no id is used twice", () => {
    const ids = wire[id]
      .map((request) => rpcOf(request)!)
      .filter((rpc) => rpc.hasId)
      .map((rpc) => rpc.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("C033, C034, C048: the request headers name the version, method and event", () => {
    for (const request of starting(wire[id])) {
      expect(request.headers).toMatchObject({
        "mcp-protocol-version": VERSION,
        "mcp-method": methodOf(request),
        "mcp-name": EVENT.name,
      });
    }
  });

  it("C066, C067: no request declares roots or sampling", () => {
    for (const request of probes(wire[id])) {
      const meta = paramsOf(request)._meta as Record<string, object>;
      expect(meta[CAPABILITIES]).toBeDefined();
      expect(Object.keys(meta[CAPABILITIES]!)).not.toContain("roots");
      expect(Object.keys(meta[CAPABILITIES]!)).not.toContain("sampling");
    }
  });

  it("C201: events/list comes before any other events request", () => {
    const events = wire[id]
      .map(methodOf)
      .filter((method) => method?.startsWith("events/"));
    expect(events[0]).toBe("events/list");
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

  it("C204, C205: every subscribe carries a whsec_ secret of 24 to 64 bytes", () => {
    const secrets = starting(wire[id])
      .filter((request) => methodOf(request) === "events/subscribe")
      .map((request) => paramsOf(request).delivery as { secret: string })
      .map(({ secret }) => decodeWebhookSecret(secret)?.length);
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    for (const bytes of secrets) {
      expect(bytes).toBeGreaterThanOrEqual(24);
      expect(bytes).toBeLessThanOrEqual(64);
    }
  });
});
