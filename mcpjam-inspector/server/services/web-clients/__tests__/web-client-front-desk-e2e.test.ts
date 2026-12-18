import { randomUUID } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { expect, it } from "vitest";
import { lateCallAfterClick } from "../../../test/support/web-clients/late-call.js";
import { ScriptedClient } from "../../../test/support/web-clients/scripted-client.js";
import {
  leaseJournal,
  type LeaseRequest,
  type SendRow,
} from "../front-desk.js";
import {
  createBackendConnectorResolver,
  createBackendToolCallLedger,
  webClientService,
} from "../backend-connector-resolver.js";
import { matchWebToolCalls } from "../web-client-trace.js";
import { hostedDesk } from "../lease-service.js";
import { serviceCalls, serviceGate } from "../hold-service.js";
import type { HoldGate } from "../hold-gate.js";

const url = process.env.LOCAL_DESK_URL;
const serviceToken = process.env.LOCAL_DESK_TOKEN;
type World = Pick<
  LeaseRequest,
  "actorUserId" | "projectId" | "organizationId" | "webAccountId"
> & {
  servers: [string, string, string];
  runner: {
    pool: string;
    os: string;
    deviceClass: string;
    controls: string[];
    versions: Record<string, string>;
  };
  registration: { runnerId: string; sessionToken: string };
};
type Snapshot = {
  leases: { status: string; needsHumanAt?: number }[];
  holds: { serverId: string; status: string }[];
  sends: SendRow[];
  usage: unknown[];
  audit: unknown[];
};

function localService() {
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !serviceToken)
    throw Error("Requires the isolated loopback fixture");
  const client = new ConvexHttpClient(url);
  const mutation = <T>(name: string, fields: object): Promise<T> =>
    client.mutation(
      makeFunctionReference<"mutation", Record<string, unknown>, T>(name),
      { serviceToken, ...fields },
    );
  const query = <T>(name: string, fields: object): Promise<T> =>
    client.query(
      makeFunctionReference<"query", Record<string, unknown>, T>(name),
      { serviceToken, ...fields },
    );
  function connect() {
    const service = webClientService({
      CONVEX_URL: url,
      INSPECTOR_SERVICE_TOKEN: serviceToken,
    });
    if (!service) throw Error("Missing fixture service");
    return service;
  }
  return { mutation, query, connect };
}

async function race(order: "web" | "scripted" | "concurrent", native: boolean) {
  const { mutation, query, connect } = localService();
  const {
    servers: [a, b, c],
    runner,
    registration,
    ...identity
  } = await mutation<World>("fixture:seed", {});
  const snapshot = () =>
    query<Snapshot>("fixture:snapshot", { projectId: identity.projectId });
  const request = (role: string, servers: string[]): LeaseRequest => ({
    ...identity,
    version: 1,
    target: "claude-web",
    runId: role + randomUUID(),
    turnId: randomUUID(),
    attemptId: randomUUID(),
    accountAffinity: "required",
    isolation: "fresh_chat",
    deadlineAt: Date.now() + 3600000,
    servers: servers.map((serverId) => ({
      serverId,
      approval: { requireToolApproval: false, answer: "deny" },
    })),
  });
  const web = request("web", [a, b]);
  const scripted = {
    ...request("scripted", [b, c]),
    ...(native ? { runner, target: "claude-macos-app" } : {}),
  };
  const { apply } = connect();
  async function binding() {
    const service = connect();
    const desk = await hostedDesk(
      service,
      identity.projectId,
      { actorUserId: identity.actorUserId },
      serviceCalls(service),
    );
    if (!desk) throw Error("Fixture disabled");
    return desk;
  }
  const [webDesk, scriptedDesk] = await Promise.all([binding(), binding()]);
  const grant = (input: LeaseRequest) =>
    (input.runId === web.runId ? webDesk : scriptedDesk).request(input);
  // A desktop label alone does not select a runner.
  expect(await grant({ ...scripted, target: "claude-desktop" })).toEqual({
    outcome: "unsupported",
    reason: "no_runner_for_target",
  });
  const [first, second] =
    order === "scripted" ? [scripted, web] : [web, scripted];
  const [left, right] =
    order === "concurrent"
      ? await Promise.all([grant(first), grant(second)])
      : [await grant(first), await grant(second)];
  if (order !== "concurrent") expect(left.outcome).toBe("granted");
  const [winner, loser, answer, other] =
    left.outcome === "granted"
      ? [first, second, left, right]
      : [second, first, right, left];
  expect(other.outcome).toBe("wait");
  if (answer.outcome !== "granted") throw Error("No winner");
  const { leaseId, generation, expiresAt, holds } = answer.lease;
  const desktopWon = native && winner === scripted;
  expect(answer.lease.runnerId).toBe(
    desktopWon ? registration.runnerId : undefined,
  );
  const { turnId, runId } = winner;
  const shared = holds.find((h) => h.serverId === b);
  if (!shared) throw Error("Missing shared connector");
  const { connectorId } = shared;
  const ref = { leaseId, generation };
  const state = async (status: string) => {
    const rows = await snapshot();
    expect(rows.leases).toMatchObject([
      { _id: leaseId, runId, turnId, status },
    ]);
    expect(rows.holds.map((h) => h.serverId).sort()).toEqual(
      winner.servers.map((s) => s.serverId).sort(),
    );
    for (const hold of rows.holds)
      expect(hold).toMatchObject({ leaseId, status, runId, turnId });
    return rows;
  };
  await state("active");
  const key = { ...ref, sendKey: turnId };
  const desk = winner === web ? webDesk : scriptedDesk;
  const journal = leaseJournal(desk.journal, leaseId, () =>
    expect(Date.now()).toBeLessThan(expiresAt),
  );
  const ledger = () => desk.calls.forTurn(leaseId, turnId);
  const replica: { holdGate?: HoldGate } = {};
  const prompt = "late " + randomUUID();
  const result = await lateCallAfterClick({
    connectorId,
    serverId: b,
    turnId,
    journal,
    prompt,
    scripted: winner === scripted,
    first: {},
    second: replica,
    async afterDisconnect() {
      expect(await journal.read(turnId)).toMatchObject({ state: "sending" });
      const sweep = (now: number) => mutation("fixture:sweep", { now });
      await sweep(expiresAt);
      await state("held");
      await sweep(expiresAt + 899999);
      expect((await snapshot()).leases[0]?.needsHumanAt).toBeUndefined();
      await sweep(expiresAt + 900000);
      expect((await state("held")).leases[0]?.needsHumanAt).toBe(
        expiresAt + 900000,
      );
      expect(await apply({ action: "renewLease", ...ref })).toMatchObject({
        reason: "stale_generation",
      });
      expect(await grant(loser)).toMatchObject({ outcome: "wait" });
      expect(
        await apply({
          action: "openWebTurnWindow",
          connectorId,
          actorUserId: identity.actorUserId,
          turnId: loser.turnId,
          runId: loser.runId,
        }),
      ).toMatchObject({ reason: "turn_running" });
      const recovery = new ScriptedClient(turnId);
      await expect(recovery.run({ journal, prompt })).rejects.toMatchObject({
        failure: { kind: "send_ambiguous" },
      });
      expect(recovery.observations).toHaveLength(0);
      expect(recovery.commands).not.toContain("dispatch");
      const replacement = connect();
      const connector =
        await createBackendConnectorResolver(replacement).resolve(connectorId);
      expect(connector?.hold).toMatchObject({
        status: "held",
        leaseId,
        turnId,
        runId,
      });
      if (!connector?.hold) throw Error("Missing hold");
      replica.holdGate = serviceGate(
        replacement,
        createBackendToolCallLedger(replacement),
        connector.hold,
      );
    },
  });
  expect(result.sends).toEqual([prompt]);
  expect(result.chatCount).toBe(1);
  expect(result.calls).toMatchObject([
    { params: { name: "echo", arguments: { message: prompt } } },
  ]);
  expect(result.reply).toBe("echo said: echo: " + prompt);
  await expect.poll(ledger).toMatchObject([
    {
      leaseId,
      runId,
      turnId,
      connectorId,
      held: true,
      state: "result",
      arguments: { message: prompt },
    },
  ]);
  expect(await grant(loser)).toMatchObject({ outcome: "wait" });
  const wire = (await ledger()).filter((row) => row.state !== "refused");
  expect(
    matchWebToolCalls({
      wire,
      conversation: result.narration,
      serverOfConnector: (id) => (id === connectorId ? b : undefined),
    }),
  ).toMatchObject([
    { match: "tool-use-id", serverId: b, toolName: "echo", state: "result" },
  ]);
  const unresolved = await state("held");
  expect(unresolved.sends).toMatchObject([{ state: "sending", leaseId }]);
  expect(unresolved.usage).toEqual([]);
  const admin = order === "scripted";
  expect(
    admin
      ? await mutation("fixture:admin", key)
      : await apply({
          action: "settleSend",
          ...key,
          state: "sent",
          settledBy: "reconciler",
          evidenceRef: wire[0].id,
        }),
  ).toMatchObject({ ok: true });
  if (desktopWon) {
    await state("resetting");
    expect(await grant(loser)).toMatchObject({ outcome: "wait" });
    expect(
      await mutation("fixture:reset", {
        ...registration,
        leaseId,
        generation: generation + 1,
      }),
    ).toEqual({ accepted: true });
  }
  for (let i = 0; i < 2; i++)
    expect(await apply({ action: "releaseLease", ...ref })).toMatchObject({
      status: "closed",
    });
  const closed = await state("closed");
  expect(closed.usage).toMatchObject([
    { leaseId, turnId, runId, target: winner.target },
  ]);
  expect(closed.sends).toMatchObject([
    { state: "sent", settledBy: admin ? "project_admin" : "reconciler" },
  ]);
  expect(closed.audit).toHaveLength(admin ? 1 : 0);
}

for (const native of [false, true]) {
  const target = native ? "registered desktop" : "web control";
  it.skipIf(!url).each(["web", "scripted", "concurrent"] as const)(
    target + ": retains the winner across a lost send acknowledgement (%s)",
    (order) => race(order, native),
    60000,
  );
}
