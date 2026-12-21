/**
 * The run page as the model under test sees it, in real Chromium, from one
 * fixed fixture session: for the tests that read the page whole (the version
 * test, the cross-surface contract and V17). It is mounted as a swarm run
 * mounts it (`browser-session-context.ts`): the run adapter's view for the
 * model's page, a pending approval drawn inert, and one App in the real
 * renderer. On the client page, the run may present its client. The same
 * page also draws a tester's session, for the contract's user-testing entry.
 */
import { build } from "esbuild";
import type { Page } from "playwright";
import { vi } from "vitest";
import {
  createTesterClientSession,
  type TesterChatSource,
} from "../../../../client/src/hooks/tester-client-session";
import {
  createRunClientSession,
  modelPageView,
} from "../../../services/run-client-session";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import { McpAppBrowserHarness } from "../../mcp-app-browser-harness";
import { clientPageRun, type ClientPageClient } from "../client-page-run";

/** An App with one button, the only control the model under test may use. */
export const SEAT_MAP_APP = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-seat", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.textContent = "Reserve seat";
  document.body.appendChild(b);
})();
`;

/** An App that shows the host context its host handed it. */
export const HOST_CONTEXT_APP = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-context", version: "1.0.0" });
(async () => {
  await app.connect();
  const out = document.createElement("pre");
  out.id = "context";
  out.textContent = JSON.stringify(app.getHostContext() ?? null);
  document.body.appendChild(out);
})();
`;

/** An App's document, its script bundled inline. */
export async function appDocumentHtml(source: string): Promise<string> {
  const bundle = await build({
    stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}

/**
 * The fixture session: a short conversation and a server with three Apps,
 * one titled with a word a Playground tool also uses.
 */
export const FIXTURE_PRESENTATION: HarnessPresentation = {
  sharedWorkspace: { id: "workspace" },
  appCatalog: {
    servers: [
      {
        serverId: "parts",
        name: "Parts",
        entries: [
          { kind: "global", toolName: "library", title: "Parts library" },
          { kind: "global", toolName: "chat", title: "Chat" },
          { kind: "thread", toolName: "details", title: "Part details" },
        ],
      },
    ],
  },
  messages: [
    { role: "user", text: "Find a seat for me" },
    { role: "assistant", text: "Here is the seat map." },
  ],
};

export interface RunPageFixture {
  page: Page;
  harness: McpAppBrowserHarness;
}

/**
 * Opens the run page with the fixture session and one App showing. Without
 * `clientPage` it is today's run page; with it, the client page, presenting
 * `clientPage.client` when the run resolved one. The caller disposes it.
 */
export async function openRunPage(options: {
  appHtml: string;
  clientPage?: { client?: ClientPageClient };
  /** The client's style, which a run's presentation carries from its target. */
  hostStyle?: string;
}): Promise<RunPageFixture> {
  const presentation: HarnessPresentation = {
    ...FIXTURE_PRESENTATION,
    ...(options.hostStyle && { hostStyle: options.hostStyle }),
  };
  let harness!: McpAppBrowserHarness;
  const run = createRunClientSession({
    sessionId: "workspace",
    // A client with plugin extensions on, as a run with a catalog has.
    host: { mcpProfile: { apps: { pluginExtensions: { enabled: true } } } },
    surface: "swarms",
    presentation: () => presentation,
    openApps: () => harness.openApps(),
    workspace: {
      open: vi.fn(async () => {}),
      select: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    },
    perform: vi.fn(async () => {}),
    ended: () => false,
  });
  harness = new McpAppBrowserHarness({
    callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
    readResource: vi.fn(),
    getWorkspacePresentation: () => presentation,
    onWorkspaceIntent: vi.fn(async () => {}),
    canOpenWorkspaceApps: true,
    ...(options.clientPage && {
      clientPage: clientPageRun(
        {
          view: () => modelPageView(run.session.view()),
          dispatch: (intent) => run.session.dispatch(intent),
        },
        () => presentation,
        options.clientPage.client,
      ),
    }),
    budgets: { renderTimeoutMs: 4000, settleTimeoutMs: 600, paintTimeoutMs: 800 },
  });
  const rendered = await harness.renderWidget({
    toolCallId: "app",
    toolName: "Seat map",
    serverId: "parts",
    html: options.appHtml,
    resourceUri: "ui://parts/seat-map",
    keepMounted: true,
  });
  if (rendered.status !== "rendered" || !rendered.bridgeInitialized) {
    await harness.dispose();
    throw new Error(`The fixture App didn't render: ${JSON.stringify(rendered)}`);
  }
  // A call waiting on its approval, which the model's page draws inert.
  run.present(
    {
      kind: "approval",
      source: "mcp",
      ownerId: "workspace",
      requestId: "call-9",
      call: { toolName: "reserve_seat", input: { seat: 12 } },
    },
    vi.fn(async () => {}),
  );
  if (options.clientPage) await harness.showClientPage();
  return { page: harness["page"]!, harness };
}

/**
 * A tester's chat on a study link, from the fixture session: its
 * conversation, the call waiting on the tester's approval, and the server
 * waiting on the tester to sign in, which a tester's page draws in the
 * conversation.
 */
export function testerChat(
  profile: TesterChatSource["profile"],
): TesterChatSource {
  return {
    sessionId: "workspace",
    scenarioId: "study",
    profile,
    messages: [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Find a seat for me" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "Here is the seat map." },
          {
            type: "tool-reserve_seat",
            toolCallId: "call-9",
            state: "approval-requested",
            input: { seat: 12 },
            approval: { id: "approval-9" },
          },
        ],
      },
    ],
    status: "ready",
    pendingElicitations: [],
    signIns: [{ serverId: "parts", serverName: "Parts", connecting: false }],
    send: vi.fn(async () => true),
    stop: vi.fn(),
    respondToElicitation: vi.fn(async () => true),
    addToolApprovalResponse: vi.fn(async () => true),
    signIn: vi.fn(async () => true),
  };
}

/**
 * Opens the client page drawn from a tester's session (`user-testing`),
 * through the client page bundle `openRunPage` opens, in the client's style.
 * The bundle's page services are a run's, so the page draws no live chat:
 * no call's approval in its card and no App inline, which the study's own
 * services add. The caller disposes it.
 */
export async function openTesterPage(options: {
  profile: TesterChatSource["profile"];
  hostStyle?: string;
}): Promise<RunPageFixture> {
  const tester = createTesterClientSession();
  tester.show(testerChat(options.profile));
  const presentation: HarnessPresentation = {
    sharedWorkspace: FIXTURE_PRESENTATION.sharedWorkspace,
    ...(options.hostStyle && { hostStyle: options.hostStyle }),
  };
  const harness = new McpAppBrowserHarness({
    callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
    readResource: vi.fn(),
    getWorkspacePresentation: () => presentation,
    clientPage: clientPageRun(
      {
        view: () => tester.session.view(),
        dispatch: (intent) => tester.session.dispatch(intent),
      },
      () => presentation,
    ),
    budgets: { renderTimeoutMs: 4000, settleTimeoutMs: 600, paintTimeoutMs: 800 },
  });
  await harness.showWorkspace();
  return { page: harness["page"]!, harness };
}
