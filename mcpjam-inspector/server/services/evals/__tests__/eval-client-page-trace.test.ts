/**
 * An eval iteration on the client page records the page beside
 * `engineVersion`: in its metadata, and from there on each of its turn traces
 * (HARN-266 PR 12). Off the page, it records nothing new (V14).
 */
import type { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ClientPageStamp } from "../../../../shared/client-page-version";
import { finalizeEvalIteration } from "../finalize-iteration.js";

const STAMP: ClientPageStamp = { version: "1", bundle: "sha256:abc" };

type Call = { ref: string; args: Record<string, unknown> };

/** A backend double; `refuseClientPage` answers as one whose turn validator predates the stamp. */
function backend(refuseClientPage = false) {
  const calls: Call[] = [];
  const action = vi.fn(async (ref: string, args: Record<string, unknown>) => {
    calls.push({ ref, args });
    if (ref === "testSuites:appendEvalTurnTrace") {
      if (refuseClientPage && "clientPage" in (args.turn as object)) {
        throw new Error("ArgumentValidationError: Object contains extra field `clientPage` that is not in the validator.");
      }
      return { skipped: false };
    }
    if (ref === "testSuites:updateTestIteration") return undefined;
    if (ref === "testSuites:lockEvalSession") return { skipped: false, locked: true, alreadyLocked: false };
    throw new Error(`unexpected action ${ref}`);
  });
  const query = vi.fn(async () => ({ status: "running" }));
  const client = { query, action } as unknown as ConvexHttpClient;
  const turns = () => calls.filter((call) => call.ref === "testSuites:appendEvalTurnTrace").map((call) => call.args.turn as Record<string, unknown>);
  const metadata = () => calls.find((call) => call.ref === "testSuites:updateTestIteration")?.args.metadata as Record<string, unknown>;
  return { client, action, turns, metadata };
}

const messages: ModelMessage[] = [0, 1].flatMap((i) => [
  { role: "user", content: `q${i}` } as ModelMessage,
  { role: "assistant", content: `a${i}` } as ModelMessage,
]);

function finalize(client: ConvexHttpClient, metadata: Record<string, unknown>) {
  return finalizeEvalIteration({
    convexClient: client,
    iterationId: "iter1",
    passed: true,
    toolsCalled: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    messages,
    spans: [0, 1].map((promptIndex) => ({
      id: `s${promptIndex}`, name: "step", category: "step" as const, startMs: 0, endMs: 1, promptIndex,
    })),
    status: "completed",
    metadata,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("an eval iteration's record of its client page", () => {
  test("rides on every turn beside engineVersion, and stays in the iteration's metadata", async () => {
    const { client, turns, metadata } = backend();
    // The runner's metadata, which always carries `engineVersion` (`buildIterationFinishParams`).
    await finalize(client, { engineVersion: "inspector-test", clientPage: STAMP });
    expect(turns()).toHaveLength(2);
    for (const turn of turns()) {
      expect(turn.clientPage).toEqual(STAMP);
      expect(turn.discoveryAtTurn).toEqual({ engineVersion: "inspector-test" });
    }
    expect(metadata()).toMatchObject({ clientPage: STAMP, engineVersion: "inspector-test" });
  });

  test("V14: off the client page, no turn and no metadata carries one", async () => {
    const { client, turns, metadata } = backend();
    await finalize(client, {});
    expect(turns().filter((turn) => "clientPage" in turn)).toEqual([]);
    expect(metadata()).not.toHaveProperty("clientPage");
  });

  test("leaves out a malformed stamp", async () => {
    const { client, turns } = backend();
    await finalize(client, { clientPage: { version: 1 } });
    expect(turns().filter((turn) => "clientPage" in turn)).toEqual([]);
  });

  test("writes every turn without it on a backend that refuses it, keeps it in the metadata, then stops asking", async () => {
    vi.useFakeTimers({ now: 0 });
    const older = backend(true);
    await finalize(older.client, { clientPage: STAMP });
    expect(older.turns().filter((turn) => !("clientPage" in turn)).map((turn) => turn.promptIndex)).toEqual([0, 1]);
    expect(older.metadata()).toMatchObject({ clientPage: STAMP });

    // The next iteration doesn't pay the refusal again for a while.
    const next = backend(true);
    await finalize(next.client, { clientPage: STAMP });
    expect(next.turns().every((turn) => !("clientPage" in turn))).toBe(true);
    expect(next.turns()).toHaveLength(2);

    // Then asks again, in case the backend has caught up.
    vi.setSystemTime(10 * 60_000);
    const current = backend();
    await finalize(current.client, { clientPage: STAMP });
    expect(current.turns().map((turn) => turn.clientPage)).toEqual([STAMP, STAMP]);
  });
});
