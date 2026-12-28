import { expect, it, vi } from "vitest";
import { fixtureDesk } from "../../../test/support/web-clients/fixture-desk.js";
import { createBackendToolCallLedger } from "../backend-connector-resolver.js";
import { createStaticConnectorResolver } from "../connectors.js";
import { createWebConnectorEndpoint } from "../forwarding-endpoint.js";
import { isRecord } from "../forwarding-wire.js";
import type { LeaseRequest } from "../front-desk.js";
import { heldCall } from "../hold-gate.js";
import {
  ARGS_INLINE_BYTES,
  ARGS_MAX_BYTES,
  serviceCalls,
  serviceGate,
} from "../hold-service.js";

const connectorId = "conn-echo";

/** Arguments whose JSON text is exactly `bytes` long. */
function argsOf(bytes: number) {
  const padding = bytes - JSON.stringify({ file: "" }).length;
  return { file: "x".repeat(padding) };
}

function call(args: Record<string, unknown>, id = 1) {
  return {
    jsonrpc: "2.0" as const,
    method: "tools/call",
    params: { name: "echo", arguments: args },
    id,
  };
}

/** A lease on the fixture desk, and the gate an endpoint builds from its hold. */
async function onLease() {
  const fixture = fixtureDesk();
  const request: LeaseRequest = {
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
    servers: [
      {
        serverId: "echo",
        approval: { requireToolApproval: false, answer: "deny" },
      },
    ],
  };
  const answer = await fixture.desk.request(request);
  if (answer.outcome !== "granted") throw new Error("Expected a grant");
  const hold = fixture.holds.get(connectorId);
  if (!hold) throw new Error("Expected a hold");
  // The desk's own answers, before the spy stands in front of them.
  const answered = fixture.service.apply;
  const apply = vi.spyOn(fixture.service, "apply");
  const upload = vi.fn(fixture.upload);
  const gate = serviceGate(
    fixture.service,
    createBackendToolCallLedger(fixture.service),
    hold,
    upload,
  );
  const sent = () =>
    apply.mock.calls
      .map(([command]) => command)
      .filter((command) => command.action === "recordBatch")
      .flatMap((command) => command.calls as Array<Record<string, unknown>>);
  const held = (args: Record<string, unknown>, id = 1) =>
    heldCall(connectorId, hold, call(args, id));
  return { ...fixture, hold, gate, answered, apply, upload, sent, held };
}

it("uploads a call over 192 KiB for its lease, then records it with the upload", async () => {
  const { gate, hold, held, sent, upload, uploads, served } = await onLease();
  const args = argsOf(ARGS_INLINE_BYTES + 1);
  const ids = await gate.recordBatch(hold.leaseId, [held(args)]);
  expect(ids).toEqual(["row-1"]);
  expect(upload).toHaveBeenCalledTimes(1);
  // Posted with the content type the desk named for the lease, exactly.
  expect(upload.mock.calls[0]?.[1]?.headers).toEqual({
    "content-type": "application/json; lease=" + hold.leaseId,
  });
  const [stored] = [...uploads.values()];
  expect(stored).toMatchObject({
    text: JSON.stringify(args),
    type: "application/json; lease=" + hold.leaseId,
  });
  const [recorded] = sent();
  expect(recorded).toMatchObject({
    argsBlob: { storageId: "storage-1", bytes: ARGS_INLINE_BYTES + 1 },
  });
  expect(recorded).not.toHaveProperty("argsJson");
  expect(served.get("row-1")).toMatchObject({
    state: "forwarded",
    leaseId: hold.leaseId,
    args: { blobId: "storage-1", bytes: ARGS_INLINE_BYTES + 1 },
  });
});

it("posts an upload as JSON when the desk names no content type", async () => {
  const { answered, apply, gate, hold, held, upload, served } = await onLease();
  // A desk from before the content type answered with the URL alone.
  apply.mockImplementation(async (command) => {
    const reply = await answered(command);
    if (command.action !== "argsUploadUrl" || !isRecord(reply)) return reply;
    const { contentType: _, ...older } = reply;
    return older;
  });
  expect(
    await gate.recordBatch(hold.leaseId, [held(argsOf(ARGS_INLINE_BYTES + 1))]),
  ).toEqual(["row-1"]);
  expect(upload.mock.calls[0]?.[1]?.headers).toEqual({
    "content-type": "application/json",
  });
  expect(served.get("row-1")).toMatchObject({ args: { blobId: "storage-1" } });
});

it("sends a call of 192 KiB or just under inline, with no upload", async () => {
  const { gate, hold, held, sent, upload, served } = await onLease();
  const args = [argsOf(ARGS_INLINE_BYTES - 1), argsOf(ARGS_INLINE_BYTES)];
  expect(
    await gate.recordBatch(hold.leaseId, [held(args[0], 1), held(args[1], 2)]),
  ).toEqual(["row-1", "row-2"]);
  expect(upload).not.toHaveBeenCalled();
  expect(sent()).toMatchObject(
    args.map((each) => ({ argsJson: JSON.stringify(each) })),
  );
  for (const recorded of sent())
    expect(recorded).not.toHaveProperty("argsBlob");
  expect(served.get("row-2")).toMatchObject({ state: "forwarded" });
});

it("records a large call refused no_hold, with no arguments, once its lease is gone", async () => {
  const { desk, gate, hold, held, sent, upload, served } = await onLease();
  // The lease ends between the connector read and the record.
  expect(await desk.release(hold.leaseId)).toBe("released");
  const args = argsOf(ARGS_INLINE_BYTES + 1);
  expect(await gate.recordBatch(hold.leaseId, [held(args)])).toBe("no_hold");
  expect(upload).not.toHaveBeenCalled();
  const [recorded] = sent();
  expect(recorded).toMatchObject({ refusal: "no_hold" });
  expect(recorded).not.toHaveProperty("argsJson");
  expect(recorded).not.toHaveProperty("argsBlob");
  expect(served.get("row-1")).toMatchObject({
    state: "refused",
    refusal: "no_hold",
  });
});

it("uploads a large call the endpoint refused, so the refused row keeps its arguments", async () => {
  const { gate, held, sent, upload, served } = await onLease();
  const args = argsOf(ARGS_INLINE_BYTES * 2);
  await gate.refuse([{ ...held(args), refusal: "approval_required" }]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(sent()).toMatchObject([
    { refusal: "approval_required", argsBlob: { storageId: "storage-1" } },
  ]);
  expect(served.get("row-1")).toMatchObject({
    state: "refused",
    refusal: "approval_required",
    args: { blobId: "storage-1" },
  });
});

it("records nothing for arguments over 8 MiB, which no form carries", async () => {
  const { gate, hold, held, apply, upload } = await onLease();
  const args = argsOf(ARGS_MAX_BYTES + 1);
  expect(await gate.recordBatch(hold.leaseId, [held(args)])).toBe(
    "not_recorded",
  );
  await gate.refuse([{ ...held(args), refusal: "approval_required" }]);
  expect(upload).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

it("records the uploads it made, refused, when another call's upload fails", async () => {
  const { gate, hold, held, sent, upload, served } = await onLease();
  upload.mockImplementationOnce(
    async () => new Response(null, { status: 503 }),
  );
  const large = argsOf(ARGS_INLINE_BYTES + 1);
  await expect(
    gate.recordBatch(hold.leaseId, [held(large, 1), held(large, 2)]),
  ).rejects.toThrow("HTTP 503");
  // Only the call whose upload landed is named, so its upload is kept on it.
  expect(sent()).toMatchObject([
    { jsonrpcId: "2", refusal: "not_recorded", argsBlob: {} },
  ]);
  expect(sent()).toHaveLength(1);
  expect([...served.values()]).toMatchObject([
    {
      state: "refused",
      refusal: "not_recorded",
      args: { blobId: "storage-2" },
    },
  ]);
});

it("forwards a large call once it is recorded with its upload", async () => {
  const { gate, served, upload } = await onLease();
  const fetchUpstream = vi.fn<typeof fetch>(async () =>
    Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "ok" }] },
    }),
  );
  const app = createWebConnectorEndpoint({
    holdGate: gate,
    fetchUpstream,
    isEnabled: async () => true,
    resolver: createStaticConnectorResolver([
      {
        connector: {
          connectorId,
          projectId: "project",
          serverId: "echo",
          auth: "capability",
        },
        upstream: { url: "https://fixture.invalid", headers: {} },
      },
    ]),
  });
  const body = JSON.stringify(call(argsOf(ARGS_INLINE_BYTES * 3)));
  const response = await app.request("/mcp/" + connectorId, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  expect(await response.json()).toMatchObject({ result: {} });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(fetchUpstream).toHaveBeenCalledTimes(1);
  await expect
    .poll(() => served.get("row-1"))
    .toMatchObject({ state: "result", args: { blobId: "storage-1" } });
});

it("reads a turn's calls back through its lease, after the lease ends too", async () => {
  const { desk, gate, hold, held, service } = await onLease();
  const small = { message: "fixture", nested: { $ref: "#/a" } };
  const large = argsOf(ARGS_INLINE_BYTES + 1);
  const ids = await gate.recordBatch(hold.leaseId, [
    held(small, 1),
    held(large, 2),
  ]);
  await gate.refuse([{ ...held(small, 3), refusal: "approval_required" }]);
  // As on the backend, a lease with a call still open is not released.
  expect(await desk.release(hold.leaseId)).toBe("forwarded");
  if (!Array.isArray(ids)) throw new Error("Expected the calls recorded");
  for (const id of ids) await gate.settle(id, { state: "result" });
  expect(await desk.release(hold.leaseId)).toBe("released");
  const owner = { projectId: "project", actorUserId: "fixture-user" };
  const lease = { leaseId: hold.leaseId, generation: 1 };
  const rows = await serviceCalls(service, owner).forTurn(lease, "turn");
  expect(rows).toMatchObject([
    { jsonrpcId: "1", state: "result", arguments: small },
    { jsonrpcId: "2", state: "result", argsInBlob: true },
    { jsonrpcId: "3", state: "refused", refusal: "approval_required" },
  ]);
  expect(rows[1]).not.toHaveProperty("arguments");
  // Only the lease's own actor reads them.
  await expect(
    serviceCalls(service, { ...owner, actorUserId: "someone" }).forTurn(
      lease,
      "turn",
    ),
  ).rejects.toThrow();
});
