/**
 * A web client turn that names its conversation's thread: it remembers the
 * vendor chat it sent to, asks the next turn's page to reopen that chat
 * alone, says when it had to start a new one, and lets go of a chat a
 * failed send left out of step.
 *
 * Evidence: fixture. The fixture vendor in a real browser, with a stand-in
 * forwarding endpoint, as in `run-web-client-turn.test.ts`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { startFixtureUpstream, type FixtureUpstream } from "../../../test/support/web-clients/fixture-upstream";
import { startFixtureVendor, type FixtureVendor } from "../../../test/support/web-clients/fixture-vendor";
import { startStandInEndpoint, type StandInEndpoint } from "../../../test/support/web-clients/stand-in-endpoint";
import { createMemorySendJournal } from "../../../utils/harness/real-ui/drive-turn";
import { createFixtureWebPageModule } from "../../../utils/harness/real-ui/fixture-web";
import type { RealUiPageModule } from "../../../utils/harness/real-ui/page-module";
import { createPlaywrightDriver } from "../../../utils/harness/real-ui/playwright-driver";
import { createInMemoryToolCallLedger, type ToolCallLedger } from "../tool-call-ledger";
import { createInMemoryTurnWindowStore, type TurnWindowStore } from "../turn-windows";
import { runWebClientTurn } from "../run-web-client-turn";
import type { WebClientEnvironment } from "../web-client-environment";
import { createWebChatThreads, type WebChatStart, type WebChatThreads } from "../web-chat-threads";

let browser: Browser;
let vendor: FixtureVendor;
let upstream: FixtureUpstream;
let endpoint: StandInEndpoint;
let windows: TurnWindowStore;
let ledger: ToolCallLedger;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});
beforeEach(async () => {
  vendor = await startFixtureVendor();
  upstream = await startFixtureUpstream();
  windows = createInMemoryTurnWindowStore();
  ledger = createInMemoryToolCallLedger();
  endpoint = await startStandInEndpoint({
    upstreamOf: (connectorId) => (connectorId === "conn-orders" ? upstream.url : undefined),
    windows,
    ledger,
  });
});
afterEach(async () => {
  await endpoint.close();
  await vendor.close();
  await upstream.close();
});

function environment(pageModule: RealUiPageModule): WebClientEnvironment {
  return {
    publicBaseUrl: endpoint.url,
    journal: createMemorySendJournal(),
    pageModule,
    async resolveAccount() {
      return { webAccountId: "account-1", accountEmail: "runner@example.com" };
    },
    async ensureConnector({ serverId }) {
      return { connectorId: `conn-${serverId}` };
    },
    async openBrowser({ sites }) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${vendor.url}/sign-in?as=runner@example.com`);
      return { driver: await createPlaywrightDriver(page, { sites }), close: () => context.close() };
    },
  };
}

/** The fixture module, whose chats the site no longer has: each reopen is recorded and refused. */
function goneChats(reopened: string[]): RealUiPageModule {
  return {
    ...createFixtureWebPageModule(vendor.url),
    async openConversation(_driver, url) {
      reopened.push(url);
      return false;
    },
  };
}

function turn(args: {
  pageModule: RealUiPageModule;
  threads: WebChatThreads;
  promptIndex: number;
  starts: WebChatStart[];
  turnWindows?: TurnWindowStore;
  holdForSteps?: boolean;
}) {
  return runWebClientTurn({
    runtimeId: "claude-web",
    projectId: "project-1",
    serverIds: ["orders"],
    prompt: "say hello",
    runId: "chat-a",
    approval: { requireToolApproval: false, answer: "deny" },
    environment: environment(args.pageModule),
    turnWindows: args.turnWindows ?? windows,
    ledger,
    stepTimeoutMs: 10_000,
    replyTimeoutMs: 20_000,
    thread: { key: "claude-web:project-1:chat:a", promptIndex: args.promptIndex },
    threads: args.threads,
    onChatStart: (start) => args.starts.push(start),
    ...(args.holdForSteps ? { holdForSteps: true } : {}),
  });
}

describe("runWebClientTurn with a conversation's thread", { timeout: 90_000 }, () => {
  it("asks the next turn's page for the first turn's chat alone, and says so when it is gone", async () => {
    const reopened: string[] = [];
    const starts: WebChatStart[] = [];
    const threads = createWebChatThreads();
    const pageModule = goneChats(reopened);
    const first = await turn({ pageModule, threads, promptIndex: 0, starts });
    if (!first.ok) throw new Error(first.failure.message);
    expect(reopened).toEqual([]);

    const second = await turn({ pageModule, threads, promptIndex: 1, starts });
    if (!second.ok) throw new Error(second.failure.message);
    expect(reopened).toEqual([first.page.conversation.url]);
    expect(second.page.conversation.url).not.toBe(first.page.conversation.url);
    expect(starts).toEqual(["new", "reopen_failed"]);
    // Its own calls only: the second turn's ledger holds none of the first's.
    expect(second.toolCalls).toHaveLength(1);
    expect(ledger.forTurn(second.turnId)).toHaveLength(1);

    // The next turn goes on from the second turn's chat.
    await turn({ pageModule, threads, promptIndex: 2, starts });
    expect(reopened[1]).toBe(second.page.conversation.url);
  });

  it("starts a new chat, and says so, when no chat matches the conversation's earlier turns", async () => {
    const reopened: string[] = [];
    const starts: WebChatStart[] = [];
    const result = await turn({ pageModule: goneChats(reopened), threads: createWebChatThreads(), promptIndex: 3, starts });
    expect(result.ok).toBe(true);
    expect(reopened).toEqual([]);
    expect(starts).toEqual(["not_continued"]);
  });

  it("lets go of the chat when a turn stops after it may have sent", async () => {
    const reopened: string[] = [];
    const threads = createWebChatThreads();
    const pageModule = goneChats(reopened);
    const first = await turn({ pageModule, threads, promptIndex: 0, starts: [] });
    expect(first.ok).toBe(true);
    const failing: RealUiPageModule = {
      ...pageModule,
      async replySignals() {
        throw new Error("the page went away");
      },
    };
    const second = await turn({ pageModule: failing, threads, promptIndex: 1, starts: [] });
    expect(second.ok).toBe(false);
    expect(reopened).toHaveLength(1);
    const starts: WebChatStart[] = [];
    await turn({ pageModule, threads, promptIndex: 2, starts });
    expect(reopened).toHaveLength(1);
    expect(starts).toEqual(["not_continued"]);
  });

  it("lets go of the chat when a turn fails after its reply was read", async () => {
    const reopened: string[] = [];
    const threads = createWebChatThreads();
    const pageModule = goneChats(reopened);
    await turn({ pageModule, threads, promptIndex: 0, starts: [] });
    // The turn's windows fail to close once, after the reply was read.
    let failClose = true;
    const closeFailsOnce: TurnWindowStore = {
      ...windows,
      close(turnId) {
        if (failClose) {
          failClose = false;
          throw new Error("the window store is down");
        }
        return windows.close(turnId);
      },
    };
    await expect(
      turn({ pageModule, threads, promptIndex: 1, starts: [], turnWindows: closeFailsOnce }),
    ).rejects.toThrow("the window store is down");
    expect(reopened).toHaveLength(1);
    const starts: WebChatStart[] = [];
    await turn({ pageModule, threads, promptIndex: 2, starts });
    expect(reopened).toHaveLength(1);
    expect(starts).toEqual(["not_continued"]);
  });

  it("hands the eval's steps the Apps a continued chat showed before the send", async () => {
    const base = createFixtureWebPageModule(vendor.url);
    const pageModule: RealUiPageModule = {
      ...base,
      // The fixture's chats take no follow-up, so "reopening" one opens the
      // composer again; the page's first node stands in for an earlier App.
      async openConversation(driver, _url, ctx) {
        await base.openNewChat(driver, ctx);
        return true;
      },
      appFrames: (tree) => tree.slice(0, 1).map((root) => ({ root })),
    };
    const threads = createWebChatThreads();
    await turn({ pageModule, threads, promptIndex: 0, starts: [] });
    const second = await turn({ pageModule, threads, promptIndex: 1, starts: [], holdForSteps: true });
    if (!second.ok || !second.held) throw new Error("expected a held turn");
    expect(second.held.appsBefore).toBe(1);
    await second.held.release();
  });

  it("opens a new chat for each turn, without a notice, on a site whose chats can't be reopened", async () => {
    const threads = createWebChatThreads();
    const pageModule = createFixtureWebPageModule(vendor.url);
    const starts: WebChatStart[] = [];
    const first = await turn({ pageModule, threads, promptIndex: 0, starts });
    const second = await turn({ pageModule, threads, promptIndex: 1, starts });
    if (!first.ok || !second.ok) throw new Error("a turn failed");
    expect(second.page.chatStart).toBe("new");
    expect(second.page.conversation.url).not.toBe(first.page.conversation.url);
    expect(starts).toEqual([]);
  });
});
