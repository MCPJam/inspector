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
    expect(await gate.forTurn("lease", "turn")).toMatchObject([
      { state: "result", toolName: "echo" },
    ]);
    expect(await gate.forTurn("another", "turn")).toEqual([]);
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
  return { ...fixture, call, fetchUpstream };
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
  expect(refused).toMatchObject([
    { leaseId: undefined, reason: expect.stringContaining("No MCPJam run") },
    { leaseId: "lease", reason: expect.any(String) },
    { leaseId: "lease", reason: expect.any(String) },
  ]);
  expect(refused[1]?.reason).not.toBe(refused[2]?.reason);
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
