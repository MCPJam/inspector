/**
 * Grading from receipts on the hosted path: a turn under a front desk lease
 * drives the fixture vendor, whose own client calls the real forwarding
 * endpoint; the endpoint records through the shared gate, and the turn reads
 * its receipts back through its lease (`turnCallPage`). The fixture desk
 * answers both with the backend's rules.
 *
 * Evidence: fixture (local test doubles), no live vendor or backend.
 */
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { ConvexError } from "convex/values";
import { chromium, type Browser } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import {
  extractRefusedToolCalls,
  extractToolCallsFromConversation,
  webLedgerIncomplete,
} from "@/shared/eval-tool-call-projection";
import { fixtureDesk } from "../../../test/support/web-clients/fixture-desk";
import {
  startFixtureUpstream,
  type FixtureUpstream,
} from "../../../test/support/web-clients/fixture-upstream";
import {
  startFixtureVendor,
  type FixtureVendor,
} from "../../../test/support/web-clients/fixture-vendor";
import { createMemorySendJournal } from "../../../utils/harness/real-ui/drive-turn";
import { createFixtureWebPageModule } from "../../../utils/harness/real-ui/fixture-web";
import { createPlaywrightDriver } from "../../../utils/harness/real-ui/playwright-driver";
import { createBackendToolCallLedger } from "../backend-connector-resolver";
import { createStaticConnectorResolver } from "../connectors";
import { createWebConnectorEndpoint } from "../forwarding-endpoint";
import { serviceCalls, serviceGate } from "../hold-service";
import { runWebClientTurn, type WebTurnApproval } from "../run-web-client-turn";
import { watchTurnCalls } from "../turn-calls";
import { webTurnMessages, withTurnCalls } from "../web-client-trace";

let browser: Browser;
let vendor: FixtureVendor;
let upstream: FixtureUpstream;
let server: ServerType | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});
beforeEach(async () => {
  vendor = await startFixtureVendor();
  upstream = await startFixtureUpstream();
});
afterEach(async () => {
  const open = server;
  server = undefined;
  if (open) await new Promise<void>((resolve) => open.close(() => resolve()));
  await vendor.close();
  await upstream.close();
});

/** One hosted turn; `unreadable` makes the front desk refuse the receipt read. */
async function hostedTurn(approval: WebTurnApproval, unreadable = false) {
  const fixture = fixtureDesk({ realTime: true });
  const owner = {
    projectId: "project-1",
    actorUserId: fixture.desk.identity.actorUserId,
  };
  const read = vi.fn(serviceCalls(fixture.service, owner).forTurn);
  if (unreadable)
    read.mockRejectedValue(new ConvexError({ code: "INVALID_EVIDENCE_LEASE" }));
  const app = createWebConnectorEndpoint({
    resolver: createStaticConnectorResolver([
      {
        connector: {
          connectorId: "conn-orders",
          projectId: "project-1",
          serverId: "orders",
          auth: "capability",
          vendor: "claude",
        },
        upstream: { url: upstream.url, headers: {} },
      },
    ]),
    // Each request reads the hold the front desk keeps for its connector.
    gateFor: (connector) =>
      serviceGate(
        fixture.service,
        createBackendToolCallLedger(fixture.service),
        fixture.holds.get(connector.connectorId),
        fixture.upload,
      ),
    isEnabled: async () => true,
    fetchUpstream: fetch,
  });
  const started = await new Promise<ServerType>((resolve) => {
    const listening = serve(
      { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
      () => resolve(listening),
    );
  });
  server = started;
  // The turn's own channel, as the harness turn watches it: its ids are the
  // endpoint's, not the ledger's, so the two join by tool use id.
  const turnId = "turn-" + Math.random().toString(36).slice(2);
  const watch = watchTurnCalls({ turnId, serverIds: ["orders"] });
  const result = await runWebClientTurn({
    turnId,
    runtimeId: "claude-web",
    projectId: "project-1",
    serverIds: ["orders"],
    prompt: "say hello",
    runId: "run-1",
    approval,
    environment: {
      publicBaseUrl: `http://127.0.0.1:${(started.address() as AddressInfo).port}`,
      journal: createMemorySendJournal(),
      pageModule: createFixtureWebPageModule(vendor.url),
      async resolveAccount() {
        return {
          webAccountId: "account-1",
          accountEmail: "runner@example.com",
        };
      },
      async ensureConnector({ serverId }) {
        return { connectorId: `conn-${serverId}` };
      },
      async openBrowser({ sites }) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`${vendor.url}/sign-in?as=runner@example.com`);
        return {
          driver: await createPlaywrightDriver(page, { sites }),
          close: () => context.close(),
        };
      },
      turnGate: {
        frontDesk: { ...fixture.desk, calls: { forTurn: read } },
        open: vi.fn(),
        close: vi.fn(),
      },
    },
    stepTimeoutMs: 10_000,
    replyTimeoutMs: 20_000,
  });
  await watch.close();
  if (!result.ok) throw new Error(`The turn failed: ${result.failure.message}`);
  // The transcript the eval grades, as the harness turn builds it.
  const calls = withTurnCalls(result.toolCalls, watch.calls());
  const messages = webTurnMessages(
    result.page.conversation,
    calls,
    result.turnId,
    result.ledgerUnread,
  );
  return {
    result,
    calls,
    messages,
    read,
    served: [...fixture.served.values()],
  };
}

const ALLOW: WebTurnApproval = { requireToolApproval: false, answer: "deny" };

it(
  "grades a hosted call on the arguments its receipt kept",
  { timeout: 90_000 },
  async () => {
    const allowed = await hostedTurn(ALLOW);
    expect(allowed.read).toHaveBeenCalled();
    expect(allowed.served).toMatchObject([
      {
        state: "result",
        args: { json: JSON.stringify({ message: "say hello" }) },
      },
    ]);
    expect(allowed.result.toolCalls).toMatchObject([
      {
        toolName: "echo",
        match: "tool-use-id",
        state: "result",
        input: { message: "say hello" },
      },
    ]);
    expect(allowed.result).not.toHaveProperty("ledgerUnread");
    // The channel's copy joins the receipt: one call, with its answer.
    expect(allowed.calls).toMatchObject([
      { toolName: "echo", state: "result", outcome: { isError: false } },
    ]);
    expect(
      extractToolCallsFromConversation({ messages: allowed.messages }),
    ).toMatchObject([
      { toolName: "echo", arguments: { message: "say hello" } },
    ]);
    expect(webLedgerIncomplete(allowed.messages)).toBe(false);
  },
);

it(
  "shows a call refused at the endpoint with its reason, and never counts it",
  { timeout: 90_000 },
  async () => {
    const refused = await hostedTurn({
      requireToolApproval: true,
      answer: "deny",
    });
    expect(
      upstream.received.filter((r) => r.method === "tools/call"),
    ).toHaveLength(0);
    expect(refused.served).toMatchObject([
      { state: "refused", refusal: "approval_required" },
    ]);
    expect(refused.result.toolCalls).toMatchObject([
      {
        toolName: "echo",
        match: "tool-use-id",
        refusalReason: "approval_required",
      },
    ]);
    expect(extractRefusedToolCalls(refused.messages)).toMatchObject([
      { toolName: "echo", reason: "approval_required" },
    ]);
    expect(
      extractToolCallsFromConversation({ messages: refused.messages }),
    ).toEqual([]);
    expect(webLedgerIncomplete(refused.messages)).toBe(false);
  },
);

it(
  "reads a hosted turn whose ledger can't be read as inconclusive, not as no calls",
  { timeout: 90_000 },
  async () => {
    const { result, messages, served } = await hostedTurn(ALLOW, true);
    // The call went through and is on the record; the turn just couldn't read it.
    expect(served).toMatchObject([{ state: "result" }]);
    expect(result.ledgerUnread).toBe(true);
    expect(webLedgerIncomplete(messages)).toBe(true);
    expect(extractToolCallsFromConversation({ messages })).toEqual([]);
  },
);
