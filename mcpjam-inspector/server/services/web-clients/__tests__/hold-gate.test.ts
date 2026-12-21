import { expect, it, vi } from "vitest";
import { fixtureHolds } from "../../../test/support/web-clients/fixture-holds.js";
import { lateCallAfterClick } from "../../../test/support/web-clients/late-call.js";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup.js";
import { createMemorySendJournal } from "../../../utils/harness/real-ui/drive-turn.js";
import { createStaticConnectorResolver } from "../connectors.js";
import { createWebConnectorEndpoint } from "../forwarding-endpoint.js";
import type { ConnectorHold } from "../hold-gate.js";
import { createInMemoryTurnWindowStore } from "../turn-windows.js";

const connectorId = "conn-fixture-0123456789abcdef";
const hold: ConnectorHold = {
  connectorId,
  leaseId: "lease",
  runId: "run",
  turnId: "turn",
  status: "active",
  serverId: "echo",
  openedAt: 0,
  approval: { requireToolApproval: false, answer: "deny" },
};

it.skipIf(!(await isChromiumInstalled()) && !process.env.CI)(
  "accepts a late call on a second endpoint through the held lease",
  async () => {
    const { gate, holds, rows } = fixtureHolds();
    holds.set(connectorId, hold);
    const result = await lateCallAfterClick({
      connectorId,
      turnId: hold.turnId,
      journal: createMemorySendJournal(),
      first: { holdGate: gate },
      second: { holdGate: gate },
      async afterDisconnect() {
        holds.set(connectorId, { ...hold, status: "held" });
      },
    });
    expect(result.calls).toHaveLength(1);
    expect(result.reply).toContain("echo: late fixture call");
    expect([...rows.values()]).toMatchObject([
      {
        leaseId: "lease",
        turnId: "turn",
        held: true,
        arguments: { message: "late fixture call" },
      },
    ]);
    const lease = { leaseId: "lease", generation: 1 };
    expect(await gate.forTurn(lease, "turn")).toMatchObject([
      { state: "result", toolName: "echo" },
    ]);
    expect(
      await gate.forTurn({ ...lease, leaseId: "another" }, "turn"),
    ).toEqual([]);
  },
  60000,
);

function setup() {
  const fixture = fixtureHolds();
  const turns = createInMemoryTurnWindowStore();
  turns.open({
    connectorId,
    turnId: "local",
    runId: "local",
    approve: async () => ({ allow: true }),
  });
  const fetchUpstream = vi.fn<typeof fetch>();
  const app = createWebConnectorEndpoint({
    turns,
    holdGate: fixture.gate,
    fetchUpstream,
    isEnabled: async () => true,
    resolver: createStaticConnectorResolver([
      {
        connector: {
          connectorId,
          projectId: "fixture",
          serverId: "echo",
          auth: "capability",
        },
        upstream: { url: "https://fixture.invalid", headers: {} },
      },
    ]),
  });
  const call = () =>
    app.request("/mcp/" + connectorId, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "echo", arguments: { message: "hello" } },
        id: 1,
      }),
    });
  return { ...fixture, app, call, fetchUpstream };
}
it("never falls back to a local window and records refusals", async () => {
  const { call, holds, refused, fetchUpstream } = setup();
  await call();
  holds.set(connectorId, {
    ...hold,
    approval: { requireToolApproval: true, answer: "deny" },
  });
  await call();
  holds.set(connectorId, {
    ...hold,
    approval: {
      ...hold.approval,
      policy: { mode: "default", denied: {}, known: [], unknownTool: "deny" },
    },
  });
  await call();
  expect(fetchUpstream).not.toHaveBeenCalled();
  // Each with the reason the endpoint refused it for.
  expect(refused).toMatchObject([
    { leaseId: undefined, refusal: "no_hold" },
    { leaseId: "lease", refusal: "approval_required" },
    { leaseId: "lease", refusal: "policy_denied" },
  ]);
});
it("answers a call the ledger refused as not recorded with that reason, not as no run", async () => {
  const { call, gate, holds, fetchUpstream } = setup();
  holds.set(connectorId, hold);
  // As the front desk refuses a call whose arguments it can't keep.
  gate.recordBatch = async () => "not_recorded";
  const text = await (await call()).text();
  expect(text).toContain("MCPJam could not record this tool call");
  expect(text).not.toContain("No MCPJam run");
  expect(fetchUpstream).not.toHaveBeenCalled();
});
it("records a call held back for its batch as not recorded, and a nameless call not at all", async () => {
  const { app, holds, refused, fetchUpstream } = setup();
  holds.set(connectorId, {
    ...hold,
    approval: {
      ...hold.approval,
      policy: {
        mode: "default",
        denied: { echo: { reason: "denyList", classification: "unknown" } },
        known: ["echo", "list"],
        unknownTool: "deny",
      },
    },
  });
  const response = await app.request("/mcp/" + connectorId, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([
      { jsonrpc: "2.0", method: "tools/call", params: { name: "echo" }, id: 1 },
      { jsonrpc: "2.0", method: "tools/call", params: { name: "list" }, id: 2 },
      { jsonrpc: "2.0", method: "tools/call", params: {}, id: 3 },
    ]),
  });
  expect(response.status).toBe(200);
  expect(fetchUpstream).not.toHaveBeenCalled();
  expect(refused).toMatchObject([
    { toolName: "echo", refusal: "policy_denied" },
    { toolName: "list", refusal: "not_recorded" },
  ]);
  expect(refused).toHaveLength(2);
});
it("fences a replacement lease even on the same turn", async () => {
  const { call, gate, holds, rows, fetchUpstream } = setup();
  holds.set(connectorId, hold);
  const record = gate.recordBatch;
  gate.recordBatch = (id, calls) => {
    holds.set(connectorId, { ...hold, leaseId: "new" });
    return record(id, calls);
  };
  expect(await (await call()).text()).toContain("No MCPJam run");
  expect(rows.size).toBe(0);
  expect(fetchUpstream).not.toHaveBeenCalled();
});
