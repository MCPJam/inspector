/**
 * The run page's client parts past its conversation and Apps, in real
 * Chromium with `client-page-swarms` on: a server's sign-in, the notice a
 * server the person put off gets, and a task's input. Each renders from the
 * run's data, the persona or script answers what a person would, and the
 * model under test's clicks on them are refused and record nothing.
 */
import { build } from "esbuild";
import type { Locator, Page } from "playwright";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AUTH_CHALLENGE_DISMISSED_MESSAGE } from "../../../../shared/auth-challenge";
import type {
  ClientIntent,
  IntentReceipt,
  SignInCard,
} from "../../../../shared/client-session/types";
import type { ScriptedStep } from "../../../../shared/scripted-steps";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import {
  createRunClientSession,
  modelPageView,
} from "../../../services/run-client-session";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
} from "../../mcp-app-browser-harness";
import { clientPageRun } from "../client-page-run";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();

// One button, the App's only control, that makes a tool call when clicked.
const BUTTON_APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-seat", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.textContent = "Reserve seat";
  b.style.cssText = "width:200px;height:60px;margin:40px";
  b.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { seat: 12 } }).catch(() => {});
  });
  document.body.appendChild(b);
})();
`;

let buttonApp = "";
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: BUTTON_APP_SRC,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  buttonApp = `<!doctype html><html><body><script>${bundle.outputFiles[0]!.text}</script></body></html>`;
}, 60_000);

const SHARED: HarnessPresentation = {
  sharedWorkspace: { id: "workspace" },
  appCatalog: {
    servers: [
      {
        serverId: "parts",
        name: "Parts",
        entries: [
          { kind: "global", toolName: "library", title: "Parts library" },
        ],
      },
    ],
  },
  messages: [
    { role: "user", text: "Show my orders" },
    { role: "assistant", text: "Parts needs you to sign in first." },
  ],
};
// A client with plugin extensions on, as a run with a catalog has.
const HOST = { mcpProfile: { apps: { pluginExtensions: { enabled: true } } } };

const CARD: SignInCard = {
  serverName: "Parts",
  serverOrigin: "https://parts.example.com",
  toolName: "list_orders",
  signal: {
    source: "tool_result_meta",
    facets: {
      challengeHeader: "bearer",
      hasResourceMetadata: false,
      hasScope: false,
      hasErrorParams: true,
    },
  },
  explanation:
    "This host tells the user to sign in, but does not retry the call.",
  expiresAt: Date.now() + 60 * 60_000,
};

const harnesses: McpAppBrowserHarness[] = [];
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose();
});

/** The run page with an App mounted, as `makeHarness` in `client-page-run.test.ts` builds it. */
async function runPage() {
  const calls: string[] = [];
  const workspace = {
    open: vi.fn(async () => {}),
    select: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const decisions = vi.fn(async () => {});
  let harness!: McpAppBrowserHarness;
  const run = createRunClientSession({
    sessionId: "workspace",
    host: HOST,
    surface: "swarms",
    presentation: () => SHARED,
    openApps: () => harness.openApps(),
    workspace,
    perform: decisions,
    ended: () => false,
  });
  const dispatched: ClientIntent[] = [];
  harness = new McpAppBrowserHarness({
    callTool: async (_serverId, name) => {
      calls.push(name);
      return { content: [{ type: "text", text: "ok" }] };
    },
    readResource: vi.fn(),
    getWorkspacePresentation: () => SHARED,
    onWorkspaceIntent: workspace.open,
    canOpenWorkspaceApps: true,
    clientPage: clientPageRun(
      {
        view: () => modelPageView(run.session.view()),
        dispatch: (intent): Promise<IntentReceipt> => {
          dispatched.push(intent);
          return run.session.dispatch(intent);
        },
      },
      () => SHARED,
    ),
    budgets: {
      renderTimeoutMs: 4000,
      settleTimeoutMs: 600,
      paintTimeoutMs: 800,
    },
  });
  harnesses.push(harness);
  expect(
    await harness.renderWidget({
      toolCallId: "app",
      toolName: "Seat map",
      serverId: "parts",
      html: buttonApp,
      resourceUri: "ui://parts/seat-map",
      keepMounted: true,
    }),
  ).toMatchObject({ status: "rendered", bridgeInitialized: true });
  return {
    harness,
    run,
    page: harness["page"]! as Page,
    calls,
    workspace,
    decisions,
    dispatched,
  };
}

/** The model under test clicks the middle of `locator`, as `computer` would. */
async function modelClick(harness: McpAppBrowserHarness, locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The control is not showing.");
  return harness.executeAction({
    toolCallId: "app",
    action: {
      action: "left_click",
      coordinate: [
        Math.round(box.x + box.width / 2),
        Math.round(box.y + box.height / 2),
      ],
    },
  });
}

/** The persona or a script clicks a host control, as its scripted step does. */
const hostClick = (name: string): ScriptedStep => ({
  kind: "click",
  target: { scope: "host", role: { role: "button", name, exact: true } },
});

describe.skipIf(!CHROMIUM_AVAILABLE)(
  "the run page's sign-in, notices and task input",
  () => {
    it("shows a server's sign-in as the client's card, which only the persona or script answers", async () => {
      const { harness, run, page, calls, workspace, dispatched } =
        await runPage();
      run.askSignIn({ serverId: "parts", requestId: "call-3", card: CARD });
      await harness.showClientPage();
      const card = page.getByRole("region", {
        name: "Sign in to Parts",
        includeHidden: true,
      });
      expect(await card.textContent()).toContain(
        "Parts (https://parts.example.com) needs you to sign in to use list_orders.",
      );
      expect(
        await card.evaluate((element) => element.closest("[inert]") !== null),
      ).toBe(true);
      expect(await card.isVisible()).toBe(true);

      for (const name of ["Connect", "Not now"]) {
        expect(
          await modelClick(
            harness,
            card.getByRole("button", { name, includeHidden: true }),
          ),
        ).toMatchObject({ note: "outside_app", widgetToolCalls: [] });
      }
      expect({
        dispatched,
        pending: run.session.view().pending.length,
      }).toEqual({ dispatched: [], pending: 1 });

      // The persona's and a script's host controls lead with the sign-in's.
      expect(harness.workspaceEntries().map(({ name }) => name)).toEqual([
        "Connect",
        "Not now",
        "Parts library",
      ]);
      expect(
        await harness.runScriptedStep({
          toolCallId: "app",
          step: hostClick("Connect"),
        }),
      ).toMatchObject({
        ok: false,
        reason:
          "Sign-in can't start in a run. Connect this server with OAuth before the run, then run it again.",
      });
      expect(await card.count()).toBe(1);
      expect(
        await harness.runScriptedStep({
          toolCallId: "app",
          step: hostClick("Not now"),
        }),
      ).toMatchObject({ ok: true });
      expect(await card.count()).toBe(0);
      expect(run.session.view().pending).toEqual([]);
      expect(
        dispatched.map((intent) => intent.kind === "sign-in" && intent.action),
      ).toEqual(["open", "dismiss"]);
      expect({ calls, opened: workspace.open.mock.calls }).toEqual({
        calls: [],
        opened: [],
      });
    }, 90_000);

    it("tells the person when a server they put off asks again, and the model can't act on it", async () => {
      const { harness, run, page, dispatched } = await runPage();
      run.askSignIn({ serverId: "parts", requestId: "call-3", card: CARD });
      await harness.showClientPage();
      expect(
        await harness.runScriptedStep({
          toolCallId: "app",
          step: hostClick("Not now"),
        }),
      ).toMatchObject({ ok: true });
      run.askSignIn({ serverId: "parts", requestId: "call-4", card: CARD });
      await harness.showClientPage();
      const notice = page
        .locator("[data-client-part='notices']")
        .getByRole("status");
      expect(await notice.textContent()).toBe(AUTH_CHALLENGE_DISMISSED_MESSAGE);
      expect(
        await page
          .getByRole("region", {
            name: "Sign in to Parts",
            includeHidden: true,
          })
          .count(),
      ).toBe(0);
      expect(harness.workspaceEntries().map(({ name }) => name)).toEqual([
        "Parts library",
      ]);
      expect(await modelClick(harness, notice)).toMatchObject({
        note: "outside_app",
        widgetToolCalls: [],
      });
      expect(dispatched).toHaveLength(1);
    }, 90_000);

    it("shows a task's input as the client asks for it, drawn inert to the model", async () => {
      const { harness, run, page, calls, decisions, dispatched } =
        await runPage();
      run.present(
        {
          kind: "question",
          mode: "task-input",
          ownerId: "parts",
          requestId: "task-ask",
          form: {
            kind: "request",
            rendezvousId: "task-ask",
            serverId: "parts",
            serverName: "Parts",
            mode: "form",
            message: "Which city should the order ship to?",
            requestedSchema: {
              type: "object",
              properties: { city: { type: "string", title: "City" } },
            },
            expiresAt: Date.now() + 60_000,
          },
        },
        decisions,
      );
      await harness.showClientPage();
      const asked = page.getByText("Which city should the order ship to?");
      expect(
        await asked.evaluate((element) => element.closest("[inert]") !== null),
      ).toBe(true);
      const accept = page.getByRole("button", {
        name: "Accept",
        includeHidden: true,
      });
      expect(await modelClick(harness, accept)).toMatchObject({
        note: "outside_app",
        widgetToolCalls: [],
      });
      expect({ decided: decisions.mock.calls, dispatched, calls }).toEqual({
        decided: [],
        dispatched: [],
        calls: [],
      });
    }, 90_000);
  },
);
