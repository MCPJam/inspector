import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Hono } from "hono";
import { beforeEach, expect, it, vi } from "vitest";
import heldConnectors from "../held-connectors.js";
import { v1OnError } from "../envelope.js";

const { query, mutation, client } = vi.hoisted(() => {
  const query = vi.fn();
  const mutation = vi.fn();
  return { query, mutation, client: vi.fn(() => ({ query, mutation })) };
});
vi.mock("../convex-client.js", () => ({ createConvexClient: client }));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "fixture",
}));
const app = new Hono().onError(v1OnError).route("/", heldConnectors);
const projectId = "a".repeat(32);
const leaseId = "b".repeat(32);
const path = `/projects/${projectId}/held-connectors`;
const key = { leaseId, generation: 3, sendKey: "pending" };
const decision = { ...key, state: "sent", reason: "Checked chat" };
const post = (body: unknown) =>
  app.request(path + "/settle", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => vi.clearAllMocks());

it("lists held servers and the review flag without leaking private fields", async () => {
  const lease = {
    ...key,
    runId: "run",
    turnId: "turn",
    heldAt: 1,
    needsHumanAt: 900001,
    connectorCount: 2,
    connectors: [
      { serverId: "s", currentServerName: "Current" },
      { serverId: "gone", currentServerName: null },
    ],
  };
  query.mockResolvedValueOnce([{ ...lease, conversationUrl: "private" }]);
  const res = await app.request(path);
  expect(await res.json()).toEqual({ leases: [lease] });
  expect(client).toHaveBeenCalledWith("fixture");
  expect(getFunctionName(query.mock.calls[0][0])).toBe(
    "webClientTurns:heldLeases",
  );
  expect(query.mock.calls[0][1]).toEqual({ projectId });
});
it("does not present a count-only response as a usable list", async () => {
  query.mockResolvedValueOnce([
    { ...key, runId: "run", turnId: "turn", heldAt: 1, connectorCount: 1 },
  ]);
  expect((await app.request(path)).status).toBe(422);
});
it.each(["sent", "not_sent"])(
  "records %s with the exact lease key and a trimmed reason",
  async (state) => {
    mutation.mockResolvedValueOnce({
      ok: true,
      entry: { state, conversationUrl: "private" },
    });
    const res = await post({ ...decision, state, reason: " Checked chat " });
    expect(await res.json()).toEqual({ state });
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe(
      "webClientTurns:settleHeldSend",
    );
    expect(mutation.mock.calls[0][1]).toEqual({
      ...decision,
      state,
      projectId,
    });
  },
);
it.each([
  { reason: " " },
  { reason: "a".repeat(501) },
  { generation: 1.1 },
  { projectId },
  { state: "unknown" },
  { sendKey: "" },
])("refuses invalid input %o", async (invalid) => {
  expect((await post({ ...decision, ...invalid })).status).toBe(400);
  expect(mutation).not.toHaveBeenCalled();
});
it.each([
  ["unknown_send", 404],
  ["forwarded_call", 409],
  ["stale_generation", 409],
] as const)("maps %s without retrying", async (reason, status) => {
  mutation.mockResolvedValueOnce({ ok: false, reason });
  expect((await post(decision)).status).toBe(status);
  expect(mutation).toHaveBeenCalledTimes(1);
});
it("distinguishes an already-settled send from a new audited decision", async () => {
  mutation.mockResolvedValueOnce({ ok: false, reason: "already_settled" });
  const res = await post(decision);
  expect(res.status).toBe(409);
  expect(await res.text()).toContain("already settled");
  expect(mutation).toHaveBeenCalledTimes(1);
});
it("does not confirm an opposite settlement", async () => {
  mutation.mockResolvedValueOnce({ ok: true, entry: { state: "not_sent" } });
  expect((await post(decision)).status).toBe(409);
});
it("propagates project admin refusals", async () => {
  const denied = new ConvexError({
    code: "FORBIDDEN",
    message: "Only a project admin can manage this.",
  });
  query.mockRejectedValueOnce(denied);
  mutation.mockRejectedValueOnce(denied);
  expect((await app.request(path)).status).toBe(403);
  expect((await post(decision)).status).toBe(403);
});
