import { afterEach, expect, it, vi } from "vitest";
import { fixtureDesk } from "../../../test/support/web-clients/fixture-desk.js";
import { ScriptedClient } from "../../../test/support/web-clients/scripted-client.js";
import { lateCallAfterClick } from "../../../test/support/web-clients/late-call.js";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup.js";
import { leaseJournal, type LeaseRequest } from "../front-desk.js";
import { startTurnLease } from "../turn-lease.js";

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
it("prevents dispatch when renewal fails", async () => {
  vi.useFakeTimers({ now: 0 });
  const { desk, input, answer } = await granted();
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
  await lease.release();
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
  expect([...sends.values()]).toMatchObject([{ state: "not_sent" }]);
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
    expect(await desk.calls.forTurn(leaseId, "turn")).toMatchObject([
      { state: "result" },
    ]);
    expect(await desk.release(leaseId)).toBe("sending");
  },
  60000,
);
