import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { name: string; args: Record<string, unknown> }[] = [];

vi.mock("../../evals/route-helpers.js", () => ({
  createConvexClient: () => {
    const record = (
      ref: Parameters<typeof getFunctionName>[0],
      args: object,
    ) => {
      calls.push({
        name: getFunctionName(ref),
        args: args as Record<string, unknown>,
      });
      return Promise.resolve({ ok: true, record: {}, generation: 1 });
    };
    return { query: record, mutation: record };
  },
}));

import { backendRefusal, convexRunGroupLaunchBackend } from "../backend.js";

/**
 * The fields each `runGroupLaunches` function declares. Convex refuses an
 * argument a function does not declare, and the engine's other tests use a
 * backend that accepts anything, so this is the one place the two meet. Keep
 * it in step with the validators in the backend's `convex/runGroupLaunches.ts`.
 */
const DECLARED = {
  getByKey: { required: ["projectId", "kind", "idempotencyKey"], optional: [] },
  begin: {
    required: ["projectId", "kind", "request", "items"],
    optional: ["swarmId", "sourceRunGroupId", "idempotencyKey"],
  },
  resume: { required: ["projectId", "runGroupId"], optional: [] },
  heartbeat: {
    required: ["projectId", "runGroupId", "generation"],
    optional: [],
  },
  recordItem: {
    required: ["projectId", "runGroupId", "generation", "itemKey", "status"],
    optional: ["runId", "deduped", "error", "reason"],
  },
  finish: {
    required: ["projectId", "runGroupId", "generation", "state"],
    optional: ["stopReason", "retryAfterAt"],
  },
} as const;

const held = { projectId: "p", runGroupId: "sr_x", generation: 2 };

/** Every call the engine makes, with every optional field it can send. */
const SENT: Record<
  keyof typeof DECLARED,
  (b: ReturnType<typeof make>) => unknown
> = {
  getByKey: (b) =>
    b.getByKey({ kind: "swarm", projectId: "p", idempotencyKey: "k" }),
  begin: (b) =>
    b.begin({
      kind: "swarm",
      projectId: "p",
      swarmId: "s",
      sourceRunGroupId: "sr_old",
      idempotencyKey: "k",
      request: { a: 1 },
      items: [],
    }),
  resume: (b) => b.resume({ projectId: "p", runGroupId: "sr_x" }),
  heartbeat: (b) => b.heartbeat(held),
  recordItem: (b) =>
    b.recordItem({
      ...held,
      itemKey: "g",
      status: "failed",
      runId: "r",
      deduped: true,
      error: { message: "m" },
      reason: "why",
    }),
  finish: (b) =>
    b.finish({
      ...held,
      state: "stopped",
      stopReason: { message: "m" },
      retryAfterAt: 1,
    }),
};

const make = () => convexRunGroupLaunchBackend<unknown>("bearer");

describe("the run group launch backend's arguments", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it.each(Object.keys(DECLARED) as (keyof typeof DECLARED)[])(
    "sends %s only the fields the backend function declares",
    async (fn) => {
      await SENT[fn](make());

      expect(calls).toHaveLength(1);
      expect(calls[0].name).toBe(`runGroupLaunches:${fn}`);
      const sent = Object.keys(calls[0].args).sort();
      const { required, optional } = DECLARED[fn];
      expect(sent).toEqual([...required, ...optional].sort());
    },
  );
});

describe("the run group launch backend's refusals", () => {
  it("answers a member's change to someone else's launch with 403 and the backend's sentence", () => {
    const refusal = backendRefusal(
      new ConvexError({
        code: "FORBIDDEN",
        message:
          "Only the person who started this launch can change it. Start a new launch instead.",
      }),
    );

    expect(refusal).toMatchObject({
      status: 403,
      message:
        "Only the person who started this launch can change it. Start a new launch instead.",
    });
  });
});
