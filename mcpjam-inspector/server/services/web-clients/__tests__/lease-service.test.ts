import { ConvexError } from "convex/values";
import { expect, it, vi } from "vitest";
import { logger } from "../../../utils/logger.js";
import {
  createBackendConnectorResolver,
  createBackendToolCallLedger,
} from "../backend-connector-resolver.js";
import { serviceCalls, serviceGate } from "../hold-service.js";
import { hostedDesk } from "../lease-service.js";
import { leaseJournal } from "../front-desk.js";
import { heldWindow } from "../hold-gate.js";
import { hashPayload } from "../tool-call-ledger.js";

const hold = {
  connectorId: "fixture",
  serverId: "server",
  approval: { answer: "deny" as const, requireToolApproval: false },
};
const ref = { leaseId: "first", generation: 4 };
const actor = { actorExternalId: "member" };
const account = { webAccountId: "account" };
const context = { organizationId: "org", actorUserId: "user", enabled: true };

/** The turn's call reader as the server mounts it. */
function reader(service: ReturnType<typeof stub>) {
  return (owner: { projectId: string; actorUserId: string }) =>
    serviceCalls(service, owner);
}

function stub() {
  const read = vi.fn<(command: Record<string, unknown>) => Promise<unknown>>();
  const apply = vi.fn<(command: Record<string, unknown>) => Promise<unknown>>();
  return { read, apply };
}

it("does not request a grant on a disabled project", async () => {
  const service = stub();
  service.read.mockResolvedValue({ actorUserId: "user", enabled: false });
  expect(
    await hostedDesk(service, "project", actor, reader(service)),
  ).toBeUndefined();
  expect(service.read).toHaveBeenCalledWith({
    action: "frontDeskContext",
    projectId: "project",
    ...actor,
  });
  expect(service.apply).not.toHaveBeenCalled();
});

it("runs without the front desk where the backend refuses its read, and says so once", async () => {
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  const service = stub();
  // A backend from before the front desk knows no such read.
  service.read.mockRejectedValue(
    new ConvexError({ code: "INVALID_WEB_CLIENT_REQUEST" }),
  );
  for (let turn = 0; turn < 2; turn++)
    expect(
      await hostedDesk(service, "project", actor, reader(service)),
    ).toBeUndefined();
  expect(service.apply).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("front desk"), {
    code: "INVALID_WEB_CLIENT_REQUEST",
  });
  // A read that failed without an answer still stops the turn.
  service.read.mockRejectedValueOnce(new Error("fetch failed"));
  await expect(
    hostedDesk(service, "project", actor, reader(service)),
  ).rejects.toThrow("fetch failed");
  warn.mockRestore();
});

it("keeps the granted generation on each journal, renewal and release command", async () => {
  const service = stub();
  service.read.mockResolvedValueOnce(context);
  const desk = await hostedDesk(service, "project", actor, reader(service));
  if (!desk) throw new Error("Expected a desk");
  service.apply.mockResolvedValueOnce({
    outcome: "granted",
    lease: { ...ref, ...account, expiresAt: 2000, holds: [hold] },
  });
  const request = {
    ...desk.identity,
    ...account,
    version: 1 as const,
    projectId: "project",
    turnId: "turn",
    runId: "run",
    target: "claude-web",
    isolation: "fresh_chat" as const,
    accountAffinity: "required" as const,
    deadlineAt: 1000,
    servers: [{ serverId: hold.serverId, approval: hold.approval }],
  };
  expect(await desk.request(request)).toMatchObject({ outcome: "granted" });
  expect(service.apply).toHaveBeenCalledWith({
    action: "requestLease",
    request,
  });
  await expect(desk.renew("other")).rejects.toThrow();
  service.apply.mockResolvedValueOnce({ ok: true, expiresAt: 3000 });
  await desk.renew(ref.leaseId);
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "renewLease",
    ...ref,
  });
  service.apply.mockResolvedValueOnce({ ok: false, reason: "open_call" });
  expect(await desk.release(ref.leaseId)).toBe("forwarded");
  service.apply.mockResolvedValueOnce({
    ok: false,
    reason: "stale_generation",
  });
  await expect(desk.release(ref.leaseId)).rejects.toThrow();
  const journal = leaseJournal(desk.journal, ref.leaseId, () => {});
  const at = new Date(100).toISOString();
  service.apply.mockResolvedValueOnce({ ok: true, claimed: false });
  expect(
    await journal.claim("turn", { at, state: "sending", model: "fixture" }),
  ).toBe(false);
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "claimSend",
    ...ref,
    sendKey: "turn",
    model: "fixture",
  });
  service.read.mockResolvedValueOnce({
    leaseId: ref.leaseId,
    sendKey: "turn",
    at: 100,
    state: "sending",
  });
  expect(await journal.read("turn")).toMatchObject({ at, state: "sending" });
  expect(service.read).toHaveBeenLastCalledWith({
    action: "readSend",
    ...ref,
    sendKey: "turn",
  });
  service.apply.mockResolvedValueOnce({ ok: false, reason: "unsettled_send" });
  expect(await desk.release(ref.leaseId)).toBe("sending");
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "releaseLease",
    ...ref,
  });
  service.apply.mockResolvedValueOnce({
    ok: false,
    reason: "stale_generation",
  });
  await expect(journal.write("turn", { at, state: "sent" })).rejects.toThrow();
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "settleSend",
    ...ref,
    sendKey: "turn",
    state: "sent",
    settledBy: "ack",
  });
  // A stop before the click is the reconciler's finding, not an acknowledgement.
  service.apply.mockResolvedValueOnce({
    ok: false,
    reason: "stale_generation",
  });
  await expect(journal.notSent?.("turn")).rejects.toThrow();
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "settleSend",
    ...ref,
    sendKey: "turn",
    state: "not_sent",
    settledBy: "reconciler",
    evidenceRef: "stopped_before_click",
  });
  service.apply.mockResolvedValueOnce({ ok: true, status: "closed" });
  expect(await desk.release(ref.leaseId)).toBe("released");
  expect(desk.identity.attemptId).not.toBe(request.attemptId);
  const retry = { ...request, ...desk.identity };
  service.read.mockResolvedValueOnce({
    ...ref,
    sendKey: "turn",
    at: 100,
    state: "sent",
  });
  expect(await desk.request(retry)).toMatchObject({ outcome: "ended" });
  service.read.mockResolvedValueOnce(null);
  service.apply.mockResolvedValueOnce({
    outcome: "granted",
    lease: {
      ...account,
      leaseId: "new",
      generation: 5,
      expiresAt: 4000,
      holds: [hold],
    },
  });
  expect(await desk.request(retry)).toMatchObject({ outcome: "granted" });
  await expect(desk.renew(ref.leaseId)).rejects.toThrow();
});

it("asks for a new lease, under a new attempt id, after a stop before the click ended the last", async () => {
  const service = stub();
  service.read.mockResolvedValueOnce(context);
  const desk = await hostedDesk(service, "project", actor, reader(service));
  if (!desk) throw new Error("Expected a desk");
  const request = {
    ...desk.identity,
    ...account,
    version: 1 as const,
    projectId: "project",
    turnId: "turn",
    runId: "run",
    target: "claude-web",
    isolation: "fresh_chat" as const,
    accountAffinity: "required" as const,
    deadlineAt: 1000,
    servers: [{ serverId: hold.serverId, approval: hold.approval }],
  };
  service.apply.mockResolvedValueOnce({
    outcome: "granted",
    lease: { ...ref, ...account, expiresAt: 2000, holds: [hold] },
  });
  await desk.request(request);
  service.apply.mockResolvedValueOnce({
    ok: true,
    entry: { ...ref, sendKey: "turn", at: 100, state: "not_sent" },
  });
  await leaseJournal(desk.journal, ref.leaseId, () => {}).notSent?.("turn");
  // The front desk closed that lease; another try needs a grant of its own.
  expect(desk.identity.attemptId).not.toBe(request.attemptId);
  service.read.mockResolvedValueOnce({
    ...ref,
    sendKey: "turn",
    at: 100,
    state: "not_sent",
  });
  service.apply.mockResolvedValueOnce({
    outcome: "granted",
    lease: {
      ...account,
      leaseId: "second",
      generation: 1,
      expiresAt: 4000,
      holds: [hold],
    },
  });
  const retry = { ...request, ...desk.identity };
  expect(await desk.request(retry)).toMatchObject({
    outcome: "granted",
    lease: { leaseId: "second" },
  });
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "requestLease",
    request: retry,
  });
});

it("uses the connector read for the hold, and rejects receipts from another lease", async () => {
  const service = stub();
  const connector = {
    ...account,
    connectorId: hold.connectorId,
    projectId: "project",
    serverId: hold.serverId,
    vendor: "claude",
    auth: "oauth",
  };
  const keys = { leaseId: ref.leaseId, runId: "run", turnId: "turn" };
  service.read.mockResolvedValueOnce({
    ...connector,
    hold: { ...hold, ...keys, held: true },
  });
  const resolved = await createBackendConnectorResolver(service).resolve(
    hold.connectorId,
  );
  if (!resolved?.hold) throw new Error("Expected hold");
  const gate = serviceGate(
    service,
    createBackendToolCallLedger(service),
    resolved.hold,
  );
  expect(heldWindow(resolved, gate.resolvedHold(resolved))).toMatchObject({
    turnId: "turn",
  });
  expect(service.read).toHaveBeenCalledTimes(1);
  const args = { marker: "fixture", nested: { $ref: "#/example" } };
  const call = {
    ...keys,
    held: true,
    connectorId: hold.connectorId,
    arguments: args,
    jsonrpcId: 9,
    toolName: "echo",
    toolUseId: undefined,
    userId: undefined,
  };
  const row = {
    ...keys,
    connectorId: hold.connectorId,
    id: "receipt",
    jsonrpcId: "9",
    argsHash: hashPayload(args),
    toolName: "echo",
    state: "forwarded",
    forwardedAt: new Date(0).toISOString(),
  };
  const other = { ...row, leaseId: "other" };
  service.apply.mockResolvedValueOnce([other]).mockResolvedValueOnce([row]);
  // Rows under another lease: this turn's hold is gone.
  expect(await gate.recordBatch(keys.leaseId, [call])).toBe("no_hold");
  expect(await gate.recordBatch(keys.leaseId, [call])).toEqual(["receipt"]);
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "recordBatch",
    connectorId: hold.connectorId,
    leaseId: keys.leaseId,
    calls: [
      {
        jsonrpcId: "9",
        argsJson: JSON.stringify(args),
        argsHash: row.argsHash,
        toolName: "echo",
      },
    ],
  });
  const refused = {
    ...row,
    id: "denied",
    state: "refused",
    refusal: "not_recorded",
  };
  service.apply.mockResolvedValueOnce([row, refused]);
  // The ledger's own reason, so the vendor hears it rather than "no run".
  expect(
    await gate.recordBatch(keys.leaseId, [call, { ...call, jsonrpcId: 10 }]),
  ).toBe("not_recorded");
  expect(service.apply).toHaveBeenLastCalledWith({
    action: "settleWebToolCall",
    id: "receipt",
    state: "error",
  });
});

it("reads the turn's own calls through its lease, as the actor the desk names", async () => {
  const service = stub();
  service.read.mockResolvedValueOnce(context);
  const desk = await hostedDesk(service, "project", actor, reader(service));
  if (!desk) throw new Error("Expected a desk");
  const keys = { leaseId: ref.leaseId, runId: "run", turnId: "turn" };
  const args = { marker: "fixture", nested: { $ref: "#/example" } };
  const row = {
    ...keys,
    connectorId: hold.connectorId,
    id: "receipt",
    jsonrpcId: "9",
    argsHash: hashPayload(args),
    toolName: "echo",
    state: "result",
    forwardedAt: new Date(0).toISOString(),
  };
  const other = { ...row, leaseId: "other" };
  const refused = {
    ...row,
    id: "denied",
    state: "refused",
    refusal: "not_recorded",
  };
  // An upload's arguments are never served: the row says only that.
  const uploaded = {
    ...row,
    id: "uploaded",
    argsBytes: 300000,
    argsInBlob: true,
  };
  service.read
    .mockResolvedValueOnce({
      entries: [{ ...row, argsJson: JSON.stringify(args) }, other],
      cursor: "next",
    })
    .mockResolvedValueOnce({ entries: [], cursor: "end" })
    .mockResolvedValueOnce({ entries: [refused, uploaded], cursor: null });
  expect(await desk.calls.forTurn(ref, keys.turnId)).toEqual([
    { ...row, arguments: args },
    refused,
    uploaded,
  ]);
  const scope = { projectId: "project", ...ref, turnId: keys.turnId };
  const page = { action: "turnCallPage", actorUserId: "user", scope };
  expect(service.read.mock.calls.slice(1)).toEqual([
    [page],
    [{ ...page, cursor: "next" }],
    [{ ...page, cursor: "end" }],
  ]);
  service.read.mockResolvedValueOnce({
    entries: [{ ...row, argsJson: "{" }],
    cursor: null,
  });
  await expect(desk.calls.forTurn(ref, keys.turnId)).rejects.toThrow();
  // The desk answers only the lease's own actor, project and generation.
  service.read.mockRejectedValueOnce(
    new ConvexError({ code: "INVALID_EVIDENCE_LEASE" }),
  );
  await expect(
    desk.calls.forTurn({ ...ref, generation: 3 }, keys.turnId),
  ).rejects.toThrow();
});

it("records each refused call with the endpoint's reason, and a policy denial's classification", async () => {
  const service = stub();
  const keys = { leaseId: ref.leaseId, runId: "run", turnId: "turn" };
  const gate = serviceGate(service, createBackendToolCallLedger(service), {
    ...hold,
    ...keys,
    status: "active",
    approval: {
      ...hold.approval,
      policy: {
        mode: "default",
        denied: { echo: { reason: "denyList", classification: "destructive" } },
        known: ["echo", "list"],
        unknownTool: "deny",
      },
    },
  });
  const call = {
    ...keys,
    held: false,
    connectorId: hold.connectorId,
    arguments: { marker: "fixture" },
    jsonrpcId: 9,
    toolName: "echo",
    toolUseId: undefined,
    userId: undefined,
  };
  service.apply.mockResolvedValueOnce([]);
  await gate.refuse([
    { ...call, refusal: "policy_denied" },
    // Held back for its batch: its own tool is allowed, so no denial rides along.
    { ...call, jsonrpcId: 10, toolName: "list", refusal: "not_recorded" },
  ]);
  const argsJson = JSON.stringify(call.arguments);
  const argsHash = hashPayload(call.arguments);
  expect(service.apply).toHaveBeenCalledWith({
    action: "recordBatch",
    connectorId: hold.connectorId,
    leaseId: keys.leaseId,
    calls: [
      {
        jsonrpcId: "9",
        toolName: "echo",
        argsHash,
        argsJson,
        refusal: "policy_denied",
        denial: { reason: "denyList", classification: "destructive" },
      },
      {
        jsonrpcId: "10",
        toolName: "list",
        argsHash,
        argsJson,
        refusal: "not_recorded",
      },
    ],
  });
  // Arguments travel as JSON text only, never as an untyped value.
  const [[command]] = service.apply.mock.calls;
  for (const sent of (command as { calls: object[] }).calls)
    expect(sent).not.toHaveProperty("args");
});
