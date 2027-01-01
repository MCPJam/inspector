import { once } from "node:events";
import { serve } from "@hono/node-server";
import { MCPClientManager } from "@mcpjam/sdk";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { extractFinalAssistantMessage } from "@/shared/eval-matching";
import { fixtureDesk } from "../../../test/support/web-clients/fixture-desk";
import { startFixtureUpstream } from "../../../test/support/web-clients/fixture-upstream";
import { startFixtureVendor } from "../../../test/support/web-clients/fixture-vendor";
import { leaseJournal } from "../front-desk";
import {
  createMemorySendJournal,
  driveRealUiTurn,
} from "../../../utils/harness/real-ui/drive-turn";
import { runHarnessTurn } from "../../../utils/harness/run-harness-turn";
import { createStaticConnectorResolver } from "../connectors";
import { createWebConnectorEndpoint } from "../forwarding-endpoint";
import { gradeWebEcho } from "../grade-web-echo";
import { fixtureVendor } from "../qa-fixture-vendor";
import { webClientToolCallLedger } from "../tool-call-ledger";
import { webClientTurnWindows } from "../turn-windows";
import { setWebClientEnvironment } from "../web-client-environment";

const connectorId = "conn-echo";
const projectId = "fixture";
const account = {
  webAccountId: "fixture",
  accountEmail: "runner@example.invalid",
};

afterEach(() => setWebClientEnvironment(undefined));

async function setup(harness: "claude-web" | "chatgpt-web", leased = false) {
  const site = await startFixtureVendor();
  onTestFinished(() => site.close());
  site.withoutToolUseIds = harness === "chatgpt-web";
  const upstream = await startFixtureUpstream();
  onTestFinished(() => upstream.close());
  upstream.oneUseReplies = true;
  const fixture = fixtureDesk({ realTime: true });
  const endpoint = createWebConnectorEndpoint({
    resolver: createStaticConnectorResolver([
      {
        connector: {
          connectorId,
          projectId,
          serverId: "echo",
          auth: "capability",
          vendor: site.withoutToolUseIds ? "chatgpt" : "claude",
        },
        upstream: { url: upstream.url, headers: {} },
      },
    ]),
    holdGate: leased ? fixture.gate : undefined,
    isEnabled: async () => true,
    fetchUpstream: fetch,
  });
  const server = serve({
    fetch: endpoint.fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP listener");
  const publicBaseUrl = "http://127.0.0.1:" + address.port;
  // Only the browser comes from hosted QA. The connector is a loopback
  // capability, and ordinary local evals use turn windows, not a lease.
  const environment = fixtureVendor(
    {
      ENVIRONMENT: "local",
      VITE_MCPJAM_HOSTED_MODE: "true",
      MCPJAM_FEATURE_FLAGS_FILE: "fixture",
      MCPJAM_QA_FIXTURE_VENDOR: new URL(site.url).port,
    },
    fixture.desk,
  )({
    publicBaseUrl,
    journal: createMemorySendJournal(),
    async resolveAccount() {
      return account;
    },
    async ensureConnector() {
      return { connectorId, auth: "capability" };
    },
    async openBrowser() {
      throw new Error("Expected the fixture browser");
    },
    ...(leased
      ? { turnGate: { frontDesk: fixture.desk, open: vi.fn(), close: vi.fn() } }
      : {}),
  });
  const page = environment.pageModule;
  if (!page) throw new Error("Expected the fixture page");
  const visible: string[] = [];
  const signals = page.replySignals;
  page.replySignals = async (driver, options) => {
    const state = await signals(driver, options);
    if (state.finished)
      visible.push(
        (await driver.readText('[data-testid="assistant-message"]')) ?? "",
      );
    return state;
  };
  setWebClientEnvironment(environment);
  const run = (marker: string) =>
    runHarnessTurn(
      {
        messages: [{ role: "user", content: marker }],
        modelId:
          harness === "claude-web"
            ? "anthropic/claude-sonnet-4.5"
            : "openai/gpt-5",
        systemPrompt: "",
        tools: {},
        mcpClientManager: new MCPClientManager(),
        harness,
        projectId,
        selectedServers: ["echo"],
        sourceType: "eval",
        evalIterationId: marker,
      },
      "none",
    );
  const receipts = () =>
    upstream.received.filter((r) => r.method === "tools/call");
  return { site, page, run, receipts, visible, fixture, environment };
}

describe.each(["claude-web", "chatgpt-web"] as const)(
  "%s fixture Echo eval",
  (harness) => {
    it(
      "grades three fresh chats against their own one-use replies",
      { timeout: 90000 },
      async () => {
        const { site, run, receipts, visible } = await setup(harness);
        const prompts: string[] = [];
        for (let trial = 0; trial < 3; trial++) {
          const marker = crypto.randomUUID();
          prompts.push(marker);
          const { messageHistory, turnTrace } = await run(marker);
          const calls = receipts().slice(trial);
          expect(calls).toHaveLength(1);
          const answer = extractFinalAssistantMessage(messageHistory);
          expect(answer).toBe("echo said: " + calls[0]?.reply);
          expect(visible[trial]).toBe(answer);
          expect(
            gradeWebEcho({
              marker,
              messages: messageHistory,
              answer: answer ?? "",
              upstream: calls.map(({ params, reply }) => ({
                name: params?.name,
                arguments: params?.arguments,
                reply,
              })),
            }),
          ).toBe("pass");
          const rows = webClientToolCallLedger.forTurn(turnTrace?.turnId ?? "");
          expect(rows).toMatchObject([{ state: "result", toolName: "echo" }]);
          if (harness === "claude-web")
            expect(rows[0]?.toolUseId).toMatch(/^toolu_fixture_/);
          else expect(rows[0]?.toolUseId).toBeUndefined();
          expect(site.sends).toEqual(prompts);
          expect([...site.chats.values()].map((chat) => chat.prompt)).toEqual(
            prompts,
          );
          expect(webClientTurnWindows.active(connectorId)).toBeUndefined();
        }
        expect(new Set(receipts().map((r) => r.reply)).size).toBe(3);
      },
    );

    it(
      "blocks before sending when the connector disappears",
      { timeout: 30000 },
      async () => {
        const { site, page, run, receipts } = await setup(harness);
        const open = page.openNewChat;
        page.openNewChat = async (driver, ctx) => {
          expect(site.connectors.size).toBe(1);
          site.connectors.clear();
          return open(driver, ctx);
        };
        const enable = page.enableConnector;
        page.enableConnector = (driver, name, ctx) =>
          enable(driver, name, { ...ctx, timeoutMs: 500 });
        await expect(run(crypto.randomUUID())).rejects.toMatchObject({
          failure: { step: "enable_connector" },
        });
        expect(site.sends).toEqual([]);
        expect(receipts()).toEqual([]);
        expect(webClientTurnWindows.active(connectorId)).toBeUndefined();
      },
    );
  },
);

it(
  "records a human check separately from connector failure",
  { timeout: 30000 },
  async () => {
    const { site, run, receipts } = await setup("claude-web");
    site.challenge = true;
    await expect(run(crypto.randomUUID())).rejects.toMatchObject({
      failure: {
        kind: "needs_sign_in",
        reason: "human_check",
        step: "sign_in_check",
      },
    });
    expect(site.sends).toEqual([]);
    expect(receipts()).toEqual([]);
  },
);

it(
  "settles the held send from the saved chat without a second click",
  { timeout: 60000 },
  async () => {
    const { site, page, run, fixture, environment, receipts } = await setup(
      "claude-web",
      true,
    );
    const { desk, holds, sends, sweep } = fixture;
    const prompt = crypto.randomUUID();
    const send = page.send;
    page.send = async (...args) => {
      await send(...args);
      throw new Error("Disconnected before acknowledgement");
    };
    await expect(run(prompt)).rejects.toMatchObject({
      failure: { kind: "send_ambiguous", step: "send" },
    });
    expect([...sends.values()]).toMatchObject([{ state: "sending" }]);
    const [row] = sends.values();
    if (!row) throw new Error("Expected a pending send");
    const { leaseId, sendKey } = row;
    await expect
      .poll(
        () => {
          sweep();
          return holds.get(connectorId);
        },
        { timeout: 5000 },
      )
      .toMatchObject({ leaseId, turnId: sendKey, status: "held" });

    // Let the vendor finish its outstanding call only after the lease expires.
    const [chat] = site.chats.values();
    if (!chat) throw new Error("Expected the original chat");
    await expect.poll(() => chat.state).toBe("awaiting_approval");
    chat.approve?.(false);
    await expect.poll(() => chat.state).toBe("done");
    expect([...fixture.rows.values()]).toMatchObject([
      { leaseId, turnId: sendKey, held: true, arguments: { message: prompt } },
    ]);
    expect(
      await desk.calls.forTurn({ leaseId, generation: 1 }, sendKey),
    ).toMatchObject([{ toolName: "echo", state: "result" }]);
    expect(await desk.release(leaseId)).toBe("sending");

    const browser = await environment.openBrowser({
      ...account,
      sites: page.sites,
    });
    try {
      const journal = leaseJournal(desk.journal, leaseId, () => {
        throw new Error("A held lease must not claim another send");
      });
      const resume = (marker: string) =>
        driveRealUiTurn({
          driver: browser.driver,
          module: page,
          journal,
          turnKey: sendKey,
          prompt: marker,
          expectedEmail: account.accountEmail,
          connectors: [],
          replyTimeoutMs: 5000,
        });
      await expect(resume("unrelated")).rejects.toMatchObject({
        failure: { kind: "send_ambiguous" },
      });
      expect(await desk.release(leaseId)).toBe("sending");
      expect(holds.get(connectorId)?.status).toBe("held");
      const result = await resume(prompt);
      expect(result.resumed).toBe(true);
      expect(result.conversation.userPrompt).toBe(prompt);
      expect(await desk.release(leaseId)).toBe("released");
    } finally {
      await browser.close();
    }
    expect(holds.size).toBe(0);
    expect(await desk.journal.read({ leaseId, sendKey })).toMatchObject({
      state: "sent",
      settledBy: "ack",
      conversationUrl: site.url + "/chat/" + chat.id,
    });
    expect(site.sends).toEqual([prompt]);
    expect(site.chats.size).toBe(1);
    expect(chat.reply).toBe("echo said: " + receipts()[0]?.reply);

    const late = await fetch(
      environment.publicBaseUrl + "/mcp/" + connectorId,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "echo", arguments: { message: "late" } },
        }),
      },
    );
    expect(await late.json()).toHaveProperty("error");
    expect(fixture.refused).toMatchObject([
      { refusal: "no_hold", toolName: "echo" },
    ]);
    expect(receipts()).toHaveLength(1);
  },
);
