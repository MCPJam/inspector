import { serve, type ServerType } from "@hono/node-server";
import { chromium } from "playwright";
import { expect } from "vitest";
import { createStaticConnectorResolver } from "../../../services/web-clients/connectors.js";
import {
  createWebConnectorEndpoint,
  type WebConnectorEndpointDeps,
} from "../../../services/web-clients/forwarding-endpoint.js";
import { createInMemoryTurnWindowStore } from "../../../services/web-clients/turn-windows.js";
import { createInMemoryToolCallLedger } from "../../../services/web-clients/tool-call-ledger.js";
import {
  driveRealUiTurn,
  type SendJournal,
} from "../../../utils/harness/real-ui/drive-turn.js";
import { createFixtureWebPageModule } from "../../../utils/harness/real-ui/fixture-web.js";
import { createPlaywrightDriver } from "../../../utils/harness/real-ui/playwright-driver.js";
import { ScriptedClient } from "./scripted-client.js";
import { startFixtureVendor } from "./fixture-vendor.js";
import { startFixtureUpstream } from "./fixture-upstream.js";

type Replica = Omit<
  WebConnectorEndpointDeps,
  "resolver" | "fetchUpstream" | "isEnabled"
>;

export async function lateCallAfterClick(options: {
  connectorId: string;
  turnId: string;
  serverId?: string;
  prompt?: string;
  scripted?: boolean;
  journal: SendJournal;
  first: Replica;
  second: Replica;
  afterDisconnect: () => Promise<void>;
}) {
  const cleanup: Array<() => Promise<void>> = [];
  try {
    const upstream = await startFixtureUpstream();
    cleanup.push(() => upstream.close());
    const vendor = await startFixtureVendor();
    cleanup.push(() => vendor.close());
    const { connectorId, turnId } = options;
    function replica(deps: Replica) {
      return createWebConnectorEndpoint({
        turns: createInMemoryTurnWindowStore(),
        ledger: createInMemoryToolCallLedger(),
        ...deps,
        resolver: createStaticConnectorResolver([
          {
            connector: {
              connectorId,
              projectId: "fixture",
              serverId: options.serverId ?? "echo",
              auth: "capability",
            },
            upstream: { url: upstream.url, headers: {} },
          },
        ]),
        isEnabled: async () => true,
        fetchUpstream: fetch,
      });
    }
    let endpoint = replica(options.first);
    const server = await new Promise<ServerType>((resolve, reject) => {
      const started = serve(
        { hostname: "127.0.0.1", port: 0, fetch: (req) => endpoint.fetch(req) },
        () => resolve(started),
      );
      started.once("error", reject);
    });
    cleanup.push(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a TCP endpoint");
    const browser = await chromium.launch({ headless: true });
    cleanup.push(() => browser.close());
    const page = await browser.newPage();
    await page.goto(vendor.url + "/sign-in?as=fixture@example.invalid");
    const prompt = options.prompt ?? "late fixture call";
    const connector = {
      name: "Echo",
      url: "http://127.0.0.1:" + address.port + "/mcp/" + connectorId,
    };
    if (options.scripted) {
      const client = new ScriptedClient(turnId);
      vendor.connectors.set(connector.name, connector.url);
      client.disconnectAfterDispatch = true;
      client.dispatch = async (message) => {
        const response = await page.request.post(vendor.url + "/api/chats", {
          data: { prompt: message, connectors: [connector.name] },
        });
        expect(response.ok()).toBe(true);
        await browser.close();
      };
      await expect(
        client.run({ prompt, journal: options.journal }),
      ).rejects.toMatchObject({
        failure: { kind: "send_ambiguous", message: "Disconnected" },
      });
      expect(client.observations).toHaveLength(1);
    } else {
      const driver = await createPlaywrightDriver(page, {
        sites: [vendor.url],
      });
      const module = createFixtureWebPageModule(vendor.url);

      await expect(
        driveRealUiTurn({
          module,
          driver: {
            ...driver,
            async click(selector) {
              await driver.click(selector);
              if (selector !== '[data-testid="send"]') return;
              await expect.poll(() => vendor.sends.length).toBe(1);
              await browser.close();
              throw new Error("Fixture driver disconnected");
            },
          },
          journal: options.journal,
          turnKey: turnId,
          prompt,
          connectors: [connector],
        }),
      ).rejects.toMatchObject({
        failure: {
          kind: "send_ambiguous",
          message: "Fixture driver disconnected",
        },
      });
    }
    await expect
      .poll(() => [...vendor.chats.values()][0]?.state)
      .toBe("awaiting_approval");
    await options.afterDisconnect();
    endpoint = replica(options.second);
    const chat = [...vendor.chats.values()][0]!;
    chat.approve?.(false);
    await expect.poll(() => chat.state).toBe("done");
    return {
      sends: vendor.sends,
      chatCount: vendor.chats.size,
      narration: chat.toolCalls.map(({ name, ...rest }) => ({
        ...rest,
        toolName: name,
      })),
      reply: chat.reply,
      calls: upstream.received.filter((row) => row.method === "tools/call"),
    };
  } finally {
    await Promise.all(cleanup.reverse().map((close) => close()));
  }
}
