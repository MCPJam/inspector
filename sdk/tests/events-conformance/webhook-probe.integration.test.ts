/**
 * The raw requests of events-6, events-8 and events-9, read off the wire, and
 * how `webhook-probe.ts` reads an answer.
 *
 * Each request breaks one thing on purpose. The first test holds the requests
 * to the Lean probe model, the second to MCPJam's normal client, and the rest
 * to the client rules the rubric lists for raw probes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  probeRefusal,
  probeReply,
} from "../../src/events-conformance/rules/webhook-probe.js";
import type { RuleReply } from "../../src/events-conformance/rules/types.js";
import type { WireRequest } from "../client-rules/harness.js";
import { FIXTURE_EVENT_NAME } from "../support/dual-era-events.js";
import {
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";
import {
  itKeepsTheClientRules,
  methodOf,
  paramsOf,
  sendsLogin,
} from "../support/events-raw-requests.js";
import { LeanWebhookProbes } from "../verification/events-rule-table.js";
import { loadFixtureTable } from "../verification/lean-table.js";

const IDS = ["events-6", "events-8", "events-9"] as const;
/** The login the run itself uses. */
const LOGIN = { query: "?eventsCaller=trusted", accessToken: "fixture-login" };

const wire: Record<(typeof IDS)[number] | "normal", WireRequest[]> = {
  "events-6": [],
  "events-8": [],
  "events-9": [],
  normal: [],
};

beforeAll(async () => {
  await Promise.all([
    ...IDS.map((id) =>
      runRulesOnFixture({
        ...LOGIN,
        sent: wire[id],
        config: { checkIds: [id] },
      })
    ),
    withEventsFixture(
      { ...LOGIN, sent: wire.normal },
      async ({ manager, serverId, receiver }) => {
        const slot = await receiver!.allocateSlot({
          logicalSubscriptionId: "normal",
          idempotencyKey: "normal",
        });
        const event = { name: FIXTURE_EVENT_NAME, arguments: {} };
        await manager.subscribeServerEvents(serverId, {
          ...event,
          cursor: null,
          delivery: { url: slot.callbackUrl, secret: slot.secret! },
        });
        await manager.unsubscribeServerEvents(serverId, {
          ...event,
          delivery: { url: slot.callbackUrl },
        });
      }
    ),
  ]);
}, 40_000);

const deliveryOf = (request: WireRequest) =>
  paramsOf(request).delivery as { mode: string; url: string; secret?: string };

/** A request as the Lean model describes it. */
function described(request: WireRequest) {
  const { url, secret } = deliveryOf(request);
  const encoded = secret?.replace(/^whsec_/, "");
  return {
    method: methodOf(request),
    login: sendsLogin(request),
    scheme: new URL(url).protocol.replace(":", ""),
    secret:
      secret === undefined || encoded === undefined
        ? null
        : {
            hasPrefix: secret.startsWith("whsec_"),
            isBase64:
              /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) &&
              encoded.length % 4 === 0,
            // Node skips a character that is not base64.
            bytes: Buffer.from(encoded, "base64").length,
          },
  };
}

/** What may differ between two sends of one request, and what a probe breaks. */
function normalized(request: WireRequest) {
  const { delivery: _delivery, ...params } = paramsOf(request);
  const {
    "content-length": _length,
    authorization: _login,
    ...headers
  } = request.headers;
  return { headers, params, delivery: Object.keys(deliveryOf(request)).sort() };
}

const calls = (requests: readonly WireRequest[]) =>
  requests.filter((request) =>
    ["events/subscribe", "events/unsubscribe"].includes(methodOf(request) ?? "")
  );

describe.each(IDS)("%s", (id) => {
  const model = loadFixtureTable(
    `${id}.json`,
    z.object({ probes: LeanWebhookProbes })
  ).probes;

  it("sends the requests of the Lean model, in its order", () => {
    // The run's own login cancels what the check left open, after the probes.
    const sent = calls(wire[id]).map(described);
    expect(sent.slice(0, model.length)).toEqual(model);
    for (const cleanup of sent.slice(model.length)) {
      expect(cleanup).toMatchObject({
        method: "events/unsubscribe",
        login: true,
        secret: null,
      });
    }
  });

  it("differs from the normal client's request only by what it breaks", () => {
    for (const request of calls(wire[id])) {
      const normal = wire.normal.find(
        (other) => methodOf(other) === methodOf(request)
      );
      expect(normalized(request)).toEqual(normalized(normal!));
    }
  });

  it("C204: every subscribe carries a secret, and no secret is sent twice in events-6", () => {
    const secrets = calls(wire[id])
      .filter((request) => methodOf(request) === "events/subscribe")
      .map((request) => deliveryOf(request).secret);
    for (const secret of secrets) expect(secret).toBeTruthy();
    if (id === "events-6") expect(new Set(secrets).size).toBe(secrets.length);
  });

  itKeepsTheClientRules(id, wire[id]);
});

describe("how an answer is read", () => {
  const refused = (code: number | null): RuleReply => ({
    ok: false,
    code,
    message: "",
  });
  const accepted: RuleReply = { ok: true, result: {} };
  const inTurn = (...replies: RuleReply[]) => {
    let sent = 0;
    return {
      send: async () => replies[sent++]!,
      count: () => sent,
    };
  };

  it("has no use for an answer without a code, or for a limit", () => {
    expect(probeReply(accepted)).toEqual({ kind: "accepted" });
    expect(probeReply(refused(-32602))).toEqual({
      kind: "refused",
      code: -32602,
    });
    expect(probeReply(refused(null))).toEqual({ kind: "unclear" });
    expect(probeReply(refused(-32025))).toEqual({ kind: "unclear" });
  });

  it.each([
    ["the right code", [refused(-32602)], { kind: "refused", code: -32602 }],
    ["an acceptance", [accepted], { kind: "accepted" }],
    [
      "another code, twice",
      [refused(-32603), refused(-32603)],
      { kind: "refused", code: -32603 },
    ],
    [
      "another code, then the right one",
      [refused(-32603), refused(-32602)],
      { kind: "unclear" },
    ],
    [
      "another code, then an acceptance",
      [refused(-32603), accepted],
      { kind: "accepted" },
    ],
  ])("asks again only after another code: %s", async (_name, replies, kind) => {
    const { send, count } = inTurn(...replies);
    await expect(probeRefusal(-32602, send)).resolves.toEqual(kind);
    expect(count()).toBe(replies.length);
  });
});
