/**
 * Wrong answers on purpose from `hooks.mcpjam.com`. A check may judge a server
 * only when the Worker gave the answer the check set, so every reply that says
 * less than that must stop the check.
 */
import { describe, expect, it } from "vitest";
import { createHostedEventsConformanceReceiver } from "../conformance-receiver.js";

const HOST = "https://hooks.example";
const INBOX = "abcdefghijklmnopqrstuvwxyz";
const REFUSED = { status: 410, body: { error: "refused" } };
const NO_ANSWER = /does not have the answer this check set/;

type Json = Record<string, unknown>;

/** The probe part of the `events-inbox` Worker, as today's one or a new one. */
function fakeWorker() {
  const state = {
    /** Today's Worker ignores the fields it does not know, and says OK. */
    old: false,
    /** Methods the trap counts. */
    counts: ["GET", "POST"],
    /** Changes the probe in the reply to a read. */
    onRead: (probe: Json): Json | undefined => probe,
    observations: [] as Json[],
  };
  const calls: Array<{ method: string; path: string; body?: Json }> = [];
  const probes = new Map<string, Json>();
  const hits = new Map<string, string[]>();
  let slots = 0;

  const answer = (method: string, path: string, body: Json): Json => {
    const [, trapped] = /redirect-target\/(.+)$/.exec(path) ?? [];
    if (trapped) {
      if (state.counts.includes(method)) hits.get(trapped)?.push(path);
      return {};
    }
    if (path.endsWith("/slots")) {
      const slotId = `slot-${++slots}`;
      probes.set(slotId, { refuseChallenge: false, redirect: false });
      hits.set(slotId, []);
      return { slotId, callbackUrl: `${HOST}/s/${slotId}`, secret: "whsec_x" };
    }
    const [, slotId = "", action] = /slots\/([^/]+)\/(.+)$/.exec(path) ?? [];
    const probe = probes.get(slotId) ?? {};
    if (action === "conformance-probe") {
      const { trap, ...answers } = body;
      if (!state.old) {
        Object.assign(probe, answers);
        if (trap)
          probe.trapUrl = `${HOST}/i/${INBOX}/redirect-target/${slotId}`;
      }
      return probe;
    }
    if (action === "conformance-observations") {
      const read = state.onRead({
        ...probe,
        ended: false,
        tooManyPosts: false,
      });
      return {
        observations: state.observations,
        rejections: [],
        redirectHits: hits.get(slotId) ?? [],
        ...(state.old || !read ? {} : { probe: read }),
      };
    }
    return {};
  };

  const receiver = createHostedEventsConformanceReceiver({
    baseUrl: HOST,
    adminToken: "admin",
    inboxId: INBOX,
    fetch: (async (input, init) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Json)
        : undefined;
      calls.push({ method, path: pathname, ...(body ? { body } : {}) });
      return Response.json(answer(method, pathname, body ?? {}));
    }) as typeof fetch,
  });
  const openSlot = async () =>
    (
      await receiver.allocateSlot({
        logicalSubscriptionId: "s",
        idempotencyKey: "k",
      })
    ).slotId;
  return { state, calls, receiver, openSlot };
}

describe("wrong answers from the hosted receiver", () => {
  it("sends the answer of a check to its own slot, without a status text", async () => {
    const { calls, receiver, openSlot } = fakeWorker();
    const slotId = await openSlot();
    await receiver.answerEvents!(
      slotId,
      { ...REFUSED, statusText: "Marked", headers: { "x-marker": "m" } },
      "first-attempt",
    );
    await receiver.answerChallenge!(slotId, { status: 503 });
    expect(calls.slice(1)).toEqual([
      {
        method: "POST",
        path: `/admin/i/${INBOX}/slots/${slotId}/conformance-probe`,
        body: {
          answerEvents: {
            ...REFUSED,
            scope: "first-attempt",
            headers: { "x-marker": "m" },
          },
        },
      },
      {
        method: "POST",
        path: `/admin/i/${INBOX}/slots/${slotId}/conformance-probe`,
        body: { answerChallenge: { status: 503 } },
      },
    ]);
    expect(await receiver.getObservations(slotId)).toEqual([]);
  });

  it("stops when the Worker is too old to know the answer", async () => {
    const { state, receiver, openSlot } = fakeWorker();
    state.old = true;
    const slotId = await openSlot();
    await expect(
      receiver.answerEvents!(slotId, REFUSED, "every-event"),
    ).rejects.toThrow(NO_ANSWER);
    await expect(receiver.answerChallenge!(slotId, REFUSED)).rejects.toThrow(
      NO_ANSWER,
    );
    await expect(receiver.trapUrl!(slotId)).rejects.toThrow(NO_ANSWER);
  });

  const READS: Array<[string, (probe: Json) => Json | undefined, RegExp]> = [
    ["no longer has the answer", () => undefined, NO_ANSWER],
    [
      "has another answer",
      (probe) => ({
        ...probe,
        answerEvents: { ...REFUSED, scope: "every-event" },
      }),
      NO_ANSWER,
    ],
    [
      "ended the URL",
      (probe) => ({ ...probe, answerEvents: undefined, ended: true }),
      /ended this check's URL before the check was done/,
    ],
    [
      "kept only some of the webhooks",
      (probe) => ({ ...probe, tooManyPosts: true }),
      /more webhooks to one URL than .* keeps/,
    ],
  ];
  it.each(READS)("stops when the Worker %s", async (_what, onRead, error) => {
    const { state, receiver, openSlot } = fakeWorker();
    const slotId = await openSlot();
    const normal = await openSlot();
    await receiver.answerEvents!(slotId, REFUSED, "first-attempt");
    state.onRead = onRead;
    await expect(receiver.getObservations(slotId)).rejects.toThrow(error);
    await expect(receiver.getRedirectHits(slotId)).rejects.toThrow(error);
    // A slot that no check gave a wrong answer reads as before.
    expect(await receiver.getObservations(normal)).toEqual([]);
  });

  it("tries the redirect target once per run, on a slot of its own", async () => {
    const { calls, receiver, openSlot } = fakeWorker();
    const [first, second] = [await openSlot(), await openSlot()];
    const url = await receiver.trapUrl!(first);
    expect(url).toBe(`${HOST}/i/${INBOX}/redirect-target/${first}`);
    await receiver.trapUrl!(second);
    const spare = `/i/${INBOX}/redirect-target/slot-3`;
    expect(calls.filter(({ path }) => path.startsWith("/i/"))).toEqual([
      { method: "GET", path: spare },
      { method: "POST", path: spare },
    ]);
    expect(await receiver.getRedirectHits(first)).toEqual([]);
    await receiver.close();
    const removed = calls.filter(({ path }) => path.endsWith("/remove"));
    expect(removed.map(({ path }) => path.split("/").at(-2))).toEqual([
      "slot-1",
      "slot-2",
      "slot-3",
    ]);
  });

  it.each(["GET", "POST"])(
    "stops when the redirect target does not count a %s",
    async (method) => {
      const { state, receiver, openSlot } = fakeWorker();
      const slotId = await openSlot();
      state.counts = state.counts.filter((counted) => counted !== method);
      await expect(receiver.trapUrl!(slotId)).rejects.toThrow(
        `did not count a ${method} to the target`,
      );
      // It may have been a passing problem, so the next check tries again.
      state.counts = ["GET", "POST"];
      await expect(receiver.trapUrl!(slotId)).resolves.toContain(slotId);
    },
  );

  it("reads a null from the Worker as not sent", async () => {
    const { state, receiver, openSlot } = fakeWorker();
    const slotId = await openSlot();
    state.observations = [{ slotId, status: 200, webhookId: null }];
    expect(await receiver.getObservations(slotId)).toEqual([
      { slotId, status: 200 },
    ]);
  });
});
