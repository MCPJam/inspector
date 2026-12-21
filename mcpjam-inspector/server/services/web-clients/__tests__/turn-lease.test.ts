import { afterEach, expect, it, vi } from "vitest";
import { fixtureDesk } from "../../../test/support/web-clients/fixture-desk.js";
import { ScriptedClient } from "../../../test/support/web-clients/scripted-client.js";
import { lateCallAfterClick } from "../../../test/support/web-clients/late-call.js";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup.js";
import { logger } from "../../../utils/logger.js";
import { leaseJournal, type LeaseRequest } from "../front-desk.js";
import {
  grantError,
  heldFor,
  keptTurnLease,
  startTurnLease,
  turnLeaseDeadline,
} from "../turn-lease.js";

function request(...servers: string[]): LeaseRequest {
  return {
    version: 1,
    organizationId: "fixture",
    actorUserId: "fixture-user",
    projectId: "project",
    runId: "run",
    turnId: "turn",
    attemptId: "first",
    target: "claude-web",
    accountAffinity: "required",
    isolation: "fresh_chat",
    deadlineAt: 10000,
    webAccountId: "fixture",
    servers: servers.map((serverId) => ({
      serverId,
      approval: { requireToolApproval: false, answer: "deny" },
    })),
  };
}
async function granted() {
  const fixture = fixtureDesk();
  const input = request("echo");
  const answer = await fixture.desk.request(input);
  if (answer.outcome !== "granted") throw new Error("Expected grant");
  const { leaseId } = answer.lease;
  const journal = leaseJournal(fixture.desk.journal, leaseId, () => {});
  return { ...fixture, input, answer, leaseId, journal };
}
afterEach(() => vi.useRealTimers());
it("renews while an eval retains the turn and stops at release", async () => {
  vi.useFakeTimers({ now: 0 });
  const { desk, input, answer, clock } = await granted();
  const lease = startTurnLease(
    desk,
    input,
    answer,
    new Map([["conn-echo", "echo"]]),
  );
  lease.start();
  const renew = vi.spyOn(desk, "renew");
  for (let i = 0; i < 3; i++) {
    clock.advance(500);
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(renew).toHaveBeenCalledTimes(3);
  expect(await lease.release()).toBe("released");
  await vi.advanceTimersByTimeAsync(2000);
  expect(renew).toHaveBeenCalledTimes(3);
});
/** Advances the desk's clock and the turn's timers together, in renewal-sized steps. */
async function elapse(clock: { advance(ms: number): void }, ms: number) {
  for (let spent = 0; spent < ms; spent += 500) {
    clock.advance(500);
    await vi.advanceTimersByTimeAsync(500);
  }
}
it("renews past the 10-minute connector wait while an eval holds the finished turn for steps", async () => {
  vi.useFakeTimers({ now: 0 });
  const fixture = fixtureDesk();
  const input = { ...request("echo"), deadlineAt: turnLeaseDeadline(0) };
  const answer = await fixture.desk.request(input);
  if (answer.outcome !== "granted") throw new Error("Expected grant");
  const lease = startTurnLease(
    fixture.desk,
    input,
    answer,
    new Map([["conn-echo", "echo"]]),
  );
  lease.start();
  // The turn has replied; its page, and so its lease, stay open for the steps.
  await elapse(fixture.clock, 15 * 60_000);
  expect(lease.signal.aborted).toBe(false);
  expect(lease.assertActive).not.toThrow();
  expect(fixture.holds.get("conn-echo")?.status).toBe("active");
  expect(await lease.release()).toBe("released");
});
it("lets no renewal outlast the deadline the lease was granted with", async () => {
  vi.useFakeTimers({ now: 0 });
  const fixture = fixtureDesk();
  // The wait for a connector is no deadline for the lease: it ends with it.
  const input = { ...request("echo"), deadlineAt: 10 * 60_000 };
  const answer = await fixture.desk.request(input);
  if (answer.outcome !== "granted") throw new Error("Expected grant");
  const lease = startTurnLease(
    fixture.desk,
    input,
    answer,
    new Map([["conn-echo", "echo"]]),
  );
  lease.start();
  await elapse(fixture.clock, 9 * 60_000);
  expect(lease.signal.aborted).toBe(false);
  await elapse(fixture.clock, 2 * 60_000);
  expect(lease.signal.aborted).toBe(true);
  expect(lease.assertActive).toThrow("The session lease expired");
  await lease.release();
});
it("goes on under one lease across a turn's tries, renewing between them, and releases it once", async () => {
  vi.useFakeTimers({ now: 0 });
  const fixture = fixtureDesk();
  const kept = keptTurnLease(fixture.desk, turnLeaseDeadline(0));
  const input = { ...request("echo"), deadlineAt: kept.deadlineAt };
  const connectors = new Map([["conn-echo", "echo"]]);
  const first = await fixture.desk.request(input);
  if (first.outcome !== "granted") throw new Error("Expected grant");
  const lease = kept.take(input, first, connectors);
  await lease.journal.claim("turn", { state: "sending", at: new Date(0).toISOString() });
  await lease.journal.write("turn", { state: "sent", at: new Date(0).toISOString(), conversationUrl: "chat" });
  // Recovery reconnects a browser, or waits for a person, between tries.
  await elapse(fixture.clock, 5 * 60_000);
  const again = await fixture.desk.request(input);
  if (again.outcome !== "granted") throw new Error("Expected the same lease");
  expect(kept.take(input, again, connectors)).toBe(lease);
  // The retry reads the send the first try confirmed, so it never sends again.
  expect(await lease.journal.read("turn")).toMatchObject({ state: "sent", conversationUrl: "chat" });
  const release = vi.spyOn(fixture.desk, "release");
  expect(await kept.release()).toBe("released");
  expect(await kept.release()).toBe("released");
  expect(release).toHaveBeenCalledTimes(1);
  expect(fixture.holds.size).toBe(0);
});
it("takes a new lease for the try after a stop before the click ended the last", async () => {
  vi.useFakeTimers({ now: 0 });
  const fixture = fixtureDesk();
  const kept = keptTurnLease(fixture.desk, turnLeaseDeadline(0));
  const connectors = new Map([["conn-echo", "echo"]]);
  const ask = () => ({
    ...request("echo"),
    ...fixture.desk.identity,
    deadlineAt: kept.deadlineAt,
  });
  const firstInput = ask();
  const first = await fixture.desk.request(firstInput);
  if (first.outcome !== "granted") throw new Error("Expected grant");
  const lease = kept.take(firstInput, first, connectors);
  await lease.journal.claim("turn", { state: "sending", at: new Date(0).toISOString() });
  await lease.journal.notSent?.("turn");
  const renew = vi.spyOn(fixture.desk, "renew");
  await elapse(fixture.clock, 2000);
  // The ended lease renews no more, and the next try asks with a new attempt.
  expect(renew).not.toHaveBeenCalled();
  const secondInput = ask();
  expect(secondInput.attemptId).not.toBe(firstInput.attemptId);
  const second = await fixture.desk.request(secondInput);
  if (second.outcome !== "granted") throw new Error("Expected a new grant");
  expect(second.lease.leaseId).not.toBe(first.lease.leaseId);
  expect(kept.take(secondInput, second, connectors)).not.toBe(lease);
  expect(await kept.release()).toBe("released");
});
it("refuses a grant with its own kind, naming the run that holds the set and for how long", () => {
  const now = 20 * 60_000;
  const held = grantError(
    {
      outcome: "wait",
      reason: "connector_busy",
      holding: { status: "held", since: now - 12 * 60_000, runId: "run-a" },
    },
    now,
  );
  expect(held.failure).toEqual({
    kind: "grant_refused",
    step: "connector",
    message:
      "Run run-a has held these connectors for 12 minutes because its send was never confirmed. Ask a project admin to release them, then send again.",
  });
  expect(
    grantError(
      {
        outcome: "wait",
        reason: "account_busy",
        holding: { status: "active", since: now - 30_000, runId: "playground" },
      },
      now,
    ).failure.message,
  ).toBe(
    "A Playground chat has been using this account for less than a minute. Send again when it finishes.",
  );
  expect(
    grantError({ outcome: "wait", reason: "connector_busy" }, now).failure
      .message,
  ).toBe("Another run is using these connectors. Send again when it finishes.");
  for (const answer of [
    { outcome: "ended", leaseId: "lease", status: "closed" },
    { outcome: "unsupported", reason: "deadline_passed" },
    { outcome: "unsupported", reason: "requirement_unavailable" },
  ] as const)
    expect(grantError(answer, now).failure).toMatchObject({
      kind: "grant_refused",
      message: expect.stringMatching(/[Ss]tart (the run|it) again\.$/),
    });
  expect(heldFor(0, 3 * 60 * 60_000)).toBe("3 hours");
  expect(heldFor(0, 60_000)).toBe("1 minute");
});
it("prevents dispatch when renewal fails, and says why", async () => {
  vi.useFakeTimers({ now: 0 });
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  const { desk, input, answer, leaseId } = await granted();
  desk.renew = async () => {
    throw new Error("lost");
  };
  const lease = startTurnLease(
    desk,
    input,
    answer,
    new Map([["conn-echo", "echo"]]),
  );
  lease.start();
  await vi.advanceTimersByTimeAsync(500);
  expect(lease.signal.aborted).toBe(true);
  expect(lease.assertActive).toThrow();
  expect(warn).toHaveBeenCalledWith(
    "[web-clients] the lease could not be renewed",
    { leaseId, message: "lost" },
  );
  desk.release = async () => {
    throw new Error("backend unreachable");
  };
  expect(await lease.release()).toBe("unknown");
  expect(warn).toHaveBeenLastCalledWith(
    "[web-clients] lease release could not be confirmed",
    { leaseId, message: "backend unreachable" },
  );
  warn.mockRestore();
});
it("settles a stop before dispatch as not sent", async () => {
  const { journal, desk, sends, leaseId } = await granted();
  const client = new ScriptedClient("turn");
  const stop = new AbortController();
  await expect(
    client.run({
      journal,
      signal: stop.signal,
      beforeSend: () => stop.abort(),
    }),
  ).rejects.toThrow();
  expect(client.observations).toEqual([]);
  // Not the driver's acknowledgement of a send: a finding, with its evidence.
  expect([...sends.values()]).toMatchObject([
    {
      state: "not_sent",
      settledBy: "reconciler",
      evidenceRef: "stopped_before_click",
    },
  ]);
  expect(await desk.release(leaseId)).toBe("released");
});
it("reopens a lost acknowledgement through a fresh journal without resending", async () => {
  const { journal, desk, sends, leaseId, clock, sweep, holds } =
    await granted();
  const client = new ScriptedClient("turn");
  client.disconnectAfterDispatch = true;
  await expect(client.run({ journal })).rejects.toThrow();
  expect(await desk.release(leaseId)).toBe("sending");
  clock.advance(2000);
  sweep();
  expect(holds.get("conn-echo")?.status).toBe("held");
  await client.run({ journal: leaseJournal(desk.journal, leaseId, () => {}) });
  expect(client.observations).toHaveLength(1);
  expect([...sends.values()]).toMatchObject([
    { state: "sent", settledBy: "ack" },
  ]);
  expect(await desk.release(leaseId)).toBe("released");
});
it.skipIf(!(await isChromiumInstalled()) && !process.env.CI)(
  "reserves the whole set and keeps the late call on the original lease",
  async () => {
    const { desk, clock, sweep, holds, gate, rows } = fixtureDesk();
    const [winner, loser] = await Promise.all([
      desk.request(request("echo", "shared")),
      desk.request({
        ...request("shared", "free"),
        turnId: "other",
        attemptId: "second",
      }),
    ]);
    expect(loser).toEqual({ outcome: "wait", reason: "connector_busy" });
    expect(holds.has("conn-free")).toBe(false);
    if (winner.outcome !== "granted") throw new Error("Expected grant");
    const { leaseId } = winner.lease;
    const journal = leaseJournal(desk.journal, leaseId, () => {});
    const result = await lateCallAfterClick({
      connectorId: "conn-echo",
      turnId: "turn",
      journal,
      first: { holdGate: gate },
      second: { holdGate: gate },
      async afterDisconnect() {
        expect(await desk.release(leaseId)).toBe("sending");
        clock.advance(1000);
        sweep();
        clock.advance(60000);
        sweep();
        expect([...holds.values()].map((h) => h.status)).toEqual([
          "held",
          "held",
        ]);
      },
    });
    expect(result.calls).toHaveLength(1);
    expect([...rows.values()]).toMatchObject([
      { leaseId, held: true, turnId: "turn" },
    ]);
    expect(await desk.calls.forTurn(winner.lease, "turn")).toMatchObject([
      { state: "result" },
    ]);
    expect(await desk.release(leaseId)).toBe("sending");
  },
  60000,
);
