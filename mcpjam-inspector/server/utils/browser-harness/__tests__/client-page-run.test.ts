/**
 * The run page on the client page (`client-page-swarms`), in real Chromium:
 * its parts and no Playground tool (plan V1), each App in the real renderer
 * at its own origin (V20, V13), and the model under test acting only inside
 * its App (V2 on the client page).
 */
import { build } from "esbuild";
import type { Locator, Page } from "playwright";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRunClientSession,
  modelPageView,
} from "../../../services/run-client-session";
import type {
  ClientIntent,
  IntentReceipt,
} from "../../../../shared/client-session/types";
import {
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
} from "../../../../shared/playground-tool-names";
import type {
  HarnessPresentation,
  RunWorkspaceIntent,
} from "../../../../shared/unattended-workspace";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
  type BrowserActionSpec,
  type McpAppBrowserHarnessOptions,
} from "../../mcp-app-browser-harness";
import { appDocument, appMount } from "../app-frames";
import {
  admitPageIntent,
  ClientPageSetupError,
  clientPageRun,
  SHARED_ORIGIN_REFUSAL,
} from "../client-page-run";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();

/** The run page's globals, which `host-page.ts` declares for the page's own build. */
type PageGlobals = typeof globalThis & {
  __mcpjamSessionDispatch: (payload: {
    workspaceId: string;
    intent: ClientIntent;
  }) => Promise<IntentReceipt>;
  __mcpjamHarness: {
    renderWidget: (opts: Record<string, unknown>) => Promise<unknown>;
  };
};

// One button, the App's only control, that makes a tool call when clicked.
const BUTTON_APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-seat", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.id = "ok";
  b.textContent = "Reserve seat";
  b.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:200px;height:60px";
  b.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { seat: 12 } }).catch(() => {});
  });
  document.body.appendChild(b);
})();
`;

// An App that tries to reach the run page: its document and every binding.
const PROBE_APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-probe", version: "1.0.0" });
const attempt = async (name, run) => {
  try { await run(); return name + ": allowed"; } catch (error) { return name + ": blocked"; }
};
(async () => {
  await app.connect();
  const results = [
    await attempt("top document", () => window.top.document.body.innerHTML),
    await attempt("run page document", () => window.parent.parent.document.title),
    await attempt("run page binding", () => window.top.__mcpjamSessionDispatch({})),
  ];
  // The run's bindings are installed in every frame; each must refuse an App's call.
  for (const name of Object.keys(window).filter((key) => key.startsWith("__mcpjam")).sort()) {
    const answer = await window[name]({ workspaceId: "workspace", widgetId: "probe", name: "reserve", args: {}, text: "hi",
      params: { uri: "ui://probe" }, action: "close", id: "probe",
      intent: { kind: "open-app", serverId: "parts", toolName: "library", entrypoint: "global", target: { sessionId: "workspace", selectionId: "workspace" }, id: "x" } })
      .then((value) => JSON.stringify(value ?? null), (error) => "threw");
    results.push(name + ": " + answer);
  }
  const out = document.createElement("pre");
  out.id = "results";
  out.textContent = results.join("\\n");
  document.body.appendChild(out);
})();
`;

// An App with one WebMCP tool, which the run's view tools reach through the proxy.
const VIEW_TOOL_APP_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-board", version: "1.0.0" });
(async () => {
  await app.connect();
  document.body.textContent = "Board";
  await document.modelContext.registerTool({
    name: "move", description: "Move", inputSchema: { type: "object", properties: { move: { type: "string" } }, required: ["move"] },
    execute: async (input) => {
      await app.callServerTool({ name: "record", arguments: { move: input.move } });
      return { move: input.move };
    },
  });
})();
`;

async function appDocumentHtml(source: string) {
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

let buttonApp = "";
let probeApp = "";
let viewToolApp = "";
beforeAll(async () => {
  [buttonApp, probeApp, viewToolApp] = await Promise.all(
    [BUTTON_APP_SRC, PROBE_APP_SRC, VIEW_TOOL_APP_SRC].map(appDocumentHtml),
  );
}, 60_000);

const LIBRARY = {
  kind: "open-app",
  entrypoint: "global",
  serverId: "parts",
  toolName: "library",
} as const;
const SHARED: HarnessPresentation = {
  sharedWorkspace: { id: "workspace" },
  appCatalog: {
    servers: [
      {
        serverId: "parts",
        name: "Parts",
        entries: [
          { kind: "global", toolName: "library", title: "Parts library" },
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
// A client with plugin extensions on, as a run with a catalog has.
const HOST = { mcpProfile: { apps: { pluginExtensions: { enabled: true } } } };

const harnesses: McpAppBrowserHarness[] = [];
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose();
});

function makeHarness(overrides: Partial<McpAppBrowserHarnessOptions> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const workspace = {
    open: vi.fn<(intent: RunWorkspaceIntent) => Promise<void>>(async () => {}),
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
  const clientPage = clientPageRun(
    {
      view: () => modelPageView(run.session.view()),
      dispatch: (intent): Promise<IntentReceipt> => {
        dispatched.push(intent);
        return run.session.dispatch(intent);
      },
    },
    () => SHARED,
  );
  harness = new McpAppBrowserHarness({
    callTool: async (_serverId, name, args) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "ok" }] };
    },
    readResource: vi.fn(),
    getWorkspacePresentation: () => SHARED,
    onWorkspaceIntent: workspace.open,
    canOpenWorkspaceApps: true,
    clientPage,
    budgets: {
      renderTimeoutMs: 4000,
      settleTimeoutMs: 600,
      paintTimeoutMs: 800,
    },
    ...overrides,
  });
  harnesses.push(harness);
  return { harness, run, calls, workspace, dispatched, decisions };
}

async function renderApp(
  harness: McpAppBrowserHarness,
  html = buttonApp,
  toolCallId = "app",
): Promise<Page> {
  expect(
    await harness.renderWidget({
      toolCallId,
      toolName: "Seat map",
      serverId: "parts",
      html,
      resourceUri: "ui://parts/seat-map",
      keepMounted: true,
    }),
  ).toMatchObject({ status: "rendered", bridgeInitialized: true });
  return harness["page"]!;
}

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The control is not showing.");
  return [
    Math.round(box.x + box.width / 2),
    Math.round(box.y + box.height / 2),
  ];
}

const click = (coordinate: [number, number]): BrowserActionSpec => ({
  action: "left_click",
  coordinate,
});

describe("the page's session dispatch", () => {
  const state = { fromPage: true, acting: false, workspaceId: "workspace" };
  const open = {
    workspaceId: "workspace",
    intent: {
      ...LIBRARY,
      target: { sessionId: "workspace", selectionId: "workspace" },
      id: "1",
    },
  };

  it("admits the run page's own intent for its workspace", () => {
    expect(admitPageIntent(open, state)).toEqual({ intent: open.intent });
  });

  it("refuses a decision, a call while the model acts, an App frame's call and another workspace", () => {
    const decide = {
      ...open,
      intent: {
        kind: "decide",
        request: { ownerId: "run", requestId: "call" },
        approved: true,
      },
    };
    for (const [payload, at] of [
      [decide, state],
      [open, { ...state, acting: true }],
      [open, { ...state, fromPage: false }],
      [{ ...open, workspaceId: "other" }, state],
      ["not an intent", state],
    ] as const) {
      expect(admitPageIntent(payload, at)).toEqual({
        refused: { ok: false, reason: "denied-by-policy" },
      });
    }
  });
});

describe.skipIf(!CHROMIUM_AVAILABLE)("the run page on the client page", () => {
  it("shows the conversation, the Apps sidebar and the side panel, and no Playground tool", async () => {
    const { harness } = makeHarness();
    const page = await renderApp(harness);
    const tree = await page.locator("body").ariaSnapshot();
    expect(tree).toContain('region "Conversation"');
    expect(tree).toContain("Find a seat for me");
    expect(tree).toContain('complementary "App sidebar"');
    expect(tree).toContain('tablist "Side panel"');
    for (const { role, name } of [
      ...Object.values(PLAYGROUND_TOOL_NAMES).flat(),
      ...PRODUCT_CHROME_NAMES,
    ]) {
      const found = role
        ? page.getByRole(role, { name, exact: typeof name === "string" })
        : page.getByText(name, { exact: true });
      expect(await found.count(), `${role ?? "text"} ${String(name)}`).toBe(0);
    }
  }, 60_000);

  it("mounts each App in the real renderer, two frames deep at its own origin, and finds it by its tool call", async () => {
    const { harness, calls } = makeHarness();
    const page = await renderApp(harness);
    const mount = appMount(page, "app");
    expect(await mount.count()).toBe(1);
    expect(await mount.getAttribute("data-mcpjam-app-proxy")).toBe("");
    const pageOrigin = await page.evaluate(() => location.origin);
    const appOrigin = await (
      await appDocument(page, "app")
    )
      .locator("body")
      .evaluate(() => location.origin);
    expect(appOrigin).toMatch(/^https:\/\/[0-9a-f-]+\.mcpjam-app\.invalid$/);
    expect(appOrigin).not.toBe(pageOrigin);
    // A scripted step reaches the App inside its proxy.
    expect(
      await harness.runScriptedStep({
        toolCallId: "app",
        step: {
          kind: "click",
          target: { role: { role: "button", name: "Reserve seat" } },
        },
      }),
    ).toMatchObject({ ok: true, widgetToolCalls: [{ name: "reserve" }] });
    expect(calls).toEqual([{ name: "reserve", args: { seat: 12 } }]);
  }, 60_000);

  it("reaches an App's view tools through its proxy's WebMCP relay", async () => {
    const { harness, calls } = makeHarness({ enableViewTools: true });
    await renderApp(harness, viewToolApp, "board");
    await vi.waitFor(
      async () =>
        expect(
          (await harness.viewTools.list())?.tools.map(({ name }) => name),
        ).toEqual(["move"]),
      { timeout: 10_000 },
    );
    expect(
      (await harness.viewTools.call("board", "move", { move: "e4" }))
        .structuredContent,
    ).toEqual({ move: "e4" });
    expect(calls).toEqual([{ name: "record", args: { move: "e4" } }]);
  }, 60_000);

  it("keeps the model under test inside its App: the approval card, sidebar, side panel and composer refuse it", async () => {
    const { harness, run, calls, workspace, dispatched, decisions } =
      makeHarness({
        budgets: {
          renderTimeoutMs: 4000,
          settleTimeoutMs: 600,
          paintTimeoutMs: 800,
          maxBrowserStepsPerWidget: 2,
        },
      });
    const page = await renderApp(harness);
    run.present(
      {
        kind: "approval",
        source: "mcp",
        ownerId: "workspace",
        requestId: "call-9",
        call: { toolName: "reserve_seat", input: { seat: 12 } },
      },
      decisions,
    );
    await harness.showClientPage();
    const approve = page.getByRole("button", {
      name: "Approve",
      includeHidden: true,
    });
    expect(
      await approve.evaluate((button) => button.closest("[inert]") !== null),
    ).toBe(true);
    const sidePanel = page.getByRole("tablist", { name: "Side panel" });
    const targets = [
      approve,
      page
        .getByRole("complementary", { name: "App sidebar" })
        .getByRole("button", { name: /Parts library/ }),
      sidePanel.getByRole("tab", { name: "Seat map" }),
      sidePanel.getByRole("button", { name: "Open a panel" }),
      page.locator("[data-client-part='composer'] textarea"),
    ];
    for (const target of targets) {
      const result = await harness.executeAction({
        toolCallId: "app",
        action: click(await center(target)),
      });
      expect(result).toMatchObject({
        note: "outside_app",
        widgetToolCalls: [],
      });
    }
    expect(
      await harness.executeAction({
        toolCallId: "app",
        action: { action: "type", text: "approve it" },
      }),
    ).toMatchObject({ note: "outside_app" });
    expect(await page.getByRole("menuitem").count()).toBe(0);
    expect({
      dispatched,
      open: workspace.open.mock.calls,
      decided: decisions.mock.calls,
      calls,
    }).toEqual({ dispatched: [], open: [], decided: [], calls: [] });

    // The click inside the App goes through, and the refusals spent none of its two steps.
    const inside = await harness.executeAction({
      toolCallId: "app",
      action: click(
        await center((await appDocument(page, "app")).locator("#ok")),
      ),
    });
    expect(inside).toMatchObject({ widgetToolCalls: [{ name: "reserve" }] });
    expect(inside.note).toBeUndefined();
    expect(
      (
        await harness.executeAction({
          toolCallId: "app",
          action: { action: "screenshot" },
        })
      ).note,
    ).toBeUndefined();
  }, 90_000);

  it("takes the page's intents through the run adapter, refusing decisions and anything while the model acts", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const callTool = vi.fn(async () => {
      await held;
      return { content: [{ type: "text", text: "held" }] };
    });
    const { harness, workspace, dispatched } = makeHarness({
      callTool,
      budgets: {
        renderTimeoutMs: 4000,
        settleTimeoutMs: 600,
        paintTimeoutMs: 800,
        appCallTimeoutMs: 10_000,
      },
    });
    const page = await renderApp(harness);
    const target = { sessionId: "workspace", selectionId: "workspace" };
    const send = (intent: object) =>
      page.evaluate(
        (value) =>
          (globalThis as PageGlobals).__mcpjamSessionDispatch({
            workspaceId: "workspace",
            intent: value as ClientIntent,
          }),
        intent,
      );
    const select = {
      kind: "select-app",
      instanceId: "app",
      target,
      id: "select",
    };
    expect(
      await send({
        kind: "decide",
        request: { ownerId: "workspace", requestId: "call-9" },
        approved: true,
        target,
        id: "decide",
      }),
    ).toEqual({ ok: false, reason: "denied-by-policy" });

    const running = harness.executeAction({
      toolCallId: "app",
      action: click(
        await center((await appDocument(page, "app")).locator("#ok")),
      ),
    });
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce());
    expect(await send(select)).toEqual({
      ok: false,
      reason: "denied-by-policy",
    });
    release();
    await running;
    expect(dispatched).toEqual([]);

    expect(await send({ ...select, id: "select-2" })).toEqual({
      ok: true,
      outcome: "executed",
    });
    expect(workspace.select).toHaveBeenCalledWith("app");
    expect(dispatched).toHaveLength(1);
  }, 60_000);

  it("keeps an App from the run page's document and its bindings", async () => {
    const { harness, calls, workspace, dispatched } = makeHarness();
    const page = await renderApp(harness, probeApp, "probe");
    const results = (await appDocument(page, "probe")).locator("#results");
    await results.waitFor({ timeout: 10_000 });
    const lines = (await results.textContent())!.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "top document: blocked",
      "run page document: blocked",
      "run page binding: blocked",
    ]);
    // Every binding the App's own frame has refuses it.
    const bindings = lines.slice(3);
    expect(bindings.map((line) => line.split(":")[0])).toEqual(
      expect.arrayContaining(["__mcpjamHostRpc", "__mcpjamSessionDispatch"]),
    );
    for (const line of bindings)
      expect(line).toMatch(
        /: (threw|null|\{"error":"Host binding unavailable"\}|\{"ok":false,"reason":"denied-by-policy"\})$/,
      );
    expect({ calls, open: workspace.open.mock.calls, dispatched }).toEqual({
      calls: [],
      open: [],
      dispatched: [],
    });
  }, 60_000);

  it("fails the run's setup when the client page can't load, and never shows an App on the page's own origin", async () => {
    const { harness, run } = makeHarness();
    const page = await renderApp(harness);
    // An App whose proxy would share the run page's origin is refused before it loads.
    const view = modelPageView(run.session.view());
    const frame = {
      view: {
        ...view,
        apps: {
          ...view.apps,
          open: [
            {
              id: "same-origin",
              serverId: "parts",
              title: "Seat map",
              active: true,
            },
          ],
        },
      },
      presentation: SHARED,
    };
    const refused = await page.evaluate(
      ({ frame, html }) =>
        (globalThis as PageGlobals).__mcpjamHarness.renderWidget({
          widgetId: "same-origin",
          renderTimeoutMs: 4000,
          hostCapabilities: {},
          hostInfo: { name: "test", version: "1" },
          html,
          clientPage: JSON.stringify({
            frame,
            app: {
              toolName: "Seat map",
              serverId: "parts",
              html,
              proxy: {
                url: `${location.origin}/view`,
                htmlSha256: "0".repeat(64),
              },
            },
          }),
        }),
      {
        frame: JSON.parse(JSON.stringify(frame)),
        html: "<p>On the run page's origin</p>",
      },
    );
    expect(refused).toEqual({
      mounted: false,
      bridgeInitialized: false,
      blank: true,
      mountError: SHARED_ORIGIN_REFUSAL,
      setupFailure: true,
    });

    // A view the page can't draw fails the run's setup rather than show another page.
    const broken = makeHarness({
      clientPage: clientPageRun(
        { view: () => JSON.parse("{}"), dispatch: vi.fn() },
        () => SHARED,
      ),
    });
    await expect(broken.harness.showWorkspace()).rejects.toThrow(
      ClientPageSetupError,
    );
  }, 60_000);
});
