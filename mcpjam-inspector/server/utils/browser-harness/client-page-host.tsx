/**
 * client-page-host.tsx — the run page on the client page, for runs with
 * `client-page-swarms` on. Bundled like `host-page.ts`, whose harness API it
 * serves, and injected in its place: the model under test sees the client
 * page every other surface shows, with each App in the real MCP Apps renderer
 * two frames deep, the sandbox proxy at the App's own origin with the App
 * inside it.
 *
 * Node still decides what renders: `renderWidget` registers the App it
 * admitted and the session view that shows it, and resolves when the App
 * initializes. The page's decisions, form and composer are drawn inert, and
 * its other actions reach the run adapter through `__mcpjamSessionDispatch`.
 */
import "./strict-zod.js";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import {
  callViewWebmcpTool,
  listViewWebmcpTools,
  type SandboxToolsRequester,
} from "@mcpjam/sdk/widget-runtime";
import { SandboxViewAdmissionError, type WidgetHost } from "@mcpjam/widget-react";
import type { McpUiResourcePermissions } from "@modelcontextprotocol/ext-apps/app-bridge";
import { HostCatalogProvider } from "@/lib/host-compat/use-host-catalog";
import { HostStyledShell } from "@/components/chat-v2/host-styled-shell";
import { SavedClientProvider } from "@/contexts/saved-client-context";
import { DEFAULT_HOST_STYLE } from "@/lib/client-styles";
import { hostSnapshotFromStyle, type HostSnapshot } from "@/lib/host-snapshot";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { ClientPage } from "@/components/client-workspace/client-page";
import { NO_CLIENT_PAGE_SERVICES, type ClientPageServices } from "@/components/client-workspace/client-page-services";
import { InspectorWidgetHostProvider } from "@/components/chat-v2/thread/mcp-apps/use-widget-host";
import { MCPAppsRenderer } from "@/components/chat-v2/thread/mcp-apps/mcp-apps-renderer";
import type { ClientSession, SessionView } from "@/shared/client-session/types";
import type { HarnessPresentation } from "../../../shared/unattended-workspace";
import type { ViewToolsPageResult } from "../webmcp-view/view-tools-page";
import { APP_MOUNT_ATTRIBUTE, APP_PROXY_ATTRIBUTE } from "./app-frames";
import { SHARED_ORIGIN_REFUSAL, type ClientPageApp, type ClientPageClient, type ClientPageFrame } from "./client-page-run";
import { createFollowUpForwarding } from "./follow-ups";
import type { HostPageRenderOptions, HostPageRenderResult } from "./host-page";
import "./host-workspace.css";

const harnessCatalog = {
  status: "fallback",
  source: "bundled",
  version: 0,
  catalog: bundledHostCompatCatalog(),
} as const;

/** An admitted view lasts the run; the renderer renews it before this. */
const VIEW_LEASE_MS = 24 * 60 * 60 * 1000;

type OpenApp = SessionView["apps"]["open"][number];

interface RunApp {
  app: ClientPageApp;
  settle: (result: HostPageRenderResult) => void;
  /** The App's bridge, through the proxy's WebMCP relay, for the run's view tools. */
  tools?: SandboxToolsRequester;
  bind: (host: WidgetHost) => WidgetHost;
  markFrame: (element: HTMLDivElement | null) => (() => void) | undefined;
}

const apps = new Map<string, RunApp>();
const followUps = createFollowUpForwarding(() => window.__mcpjamHostFollowUp);
let workspaceId: string | undefined;
let presentation: HarnessPresentation = {};
let presented: ClientPageClient | undefined;
let view: SessionView | undefined;
const listeners = new Set<() => void>();

/** The run adapter's session as the page sees it: Node's view, and dispatch through Node. */
const session: ClientSession = {
  view: () => {
    if (!view) throw new Error("The run page has no session view yet.");
    return view;
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  async dispatch(intent) {
    const dispatch = window.__mcpjamSessionDispatch;
    if (!dispatch || !workspaceId) return { ok: false, reason: "unsupported" };
    return dispatch({ workspaceId, intent });
  },
};

async function callHostTool(widgetId: string, name: string, args: Record<string, unknown>) {
  const rpc = window.__mcpjamHostRpc;
  if (!rpc) throw new Error("host RPC binding not installed");
  const out = await rpc({ widgetId, name, args });
  if (out.error) throw new Error(out.error);
  return out.result;
}

/** What the renderer asks its host for, answered with what the harness admitted for this App. */
function runAppHost(widgetId: string, entry: Pick<RunApp, "app" | "settle">, keepTools: (tools?: SandboxToolsRequester) => void) {
  const { app } = entry;
  return (host: WidgetHost): WidgetHost => ({
    ...host,
    services: {
      ...host.services,
      fetchWidgetContent: async () => ({
        html: app.html,
        csp: app.csp,
        permissions: app.permissions as McpUiResourcePermissions | undefined,
        mimeTypeValid: true,
        // The harness sends the App's document as it read it; a swarm never adds the compat runtime.
        injectedOpenAiCompat: false,
      }),
      prepareSandboxView: async (request) => {
        const proxy = new URL(app.proxy.url);
        // An App on the run page's own origin could read the page and act as
        // the person, so the renderer never falls back to it: the run stops.
        if (proxy.protocol !== "https:" || proxy.origin === window.location.origin) {
          entry.settle({ mounted: false, bridgeInitialized: false, blank: true, mountError: SHARED_ORIGIN_REFUSAL, setupFailure: true });
          throw new SandboxViewAdmissionError();
        }
        // The proxy admits this App's bytes only, so a modal's document has no view here.
        if (request.source.toolCallId !== widgetId || request.html !== app.html) throw new SandboxViewAdmissionError();
        return { admissionId: widgetId, proxyUrl: proxy.href, htmlSha256: app.proxy.htmlSha256, expiresAt: Date.now() + VIEW_LEASE_MS };
      },
      releaseSandboxView: async () => undefined,
      readResourceV2: async (params) => {
        const read = window.__mcpjamHostReadResource;
        if (!read) throw new Error("Resource read binding unavailable");
        const out = await read({ widgetId, params });
        if ("error" in out) throw new Error(out.error);
        return out.result;
      },
      updateModelContext: async (params) => {
        const update = window.__mcpjamHostContext;
        if (!update) throw new Error("App context service unavailable");
        const { _meta } = await update({ widgetId, params });
        return { _meta };
      },
      configureAppBridge: (bridge) => {
        keepTools(bridge);
        return () => keepTools(undefined);
      },
    },
  });
}

/** Marks the proxy frame as this App's mount, so the harness finds it by its tool call (`app-frames.ts`). */
function frameMarker(widgetId: string) {
  return (element: HTMLDivElement | null) => {
    if (!element) return undefined;
    const mark = () => {
      const frame = element.querySelector("iframe");
      if (!frame || frame.getAttribute(APP_MOUNT_ATTRIBUTE) === widgetId) return;
      frame.setAttribute(APP_MOUNT_ATTRIBUTE, widgetId);
      frame.setAttribute(APP_PROXY_ATTRIBUTE, "");
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  };
}

function admit(widgetId: string, app: ClientPageApp, resolve: (result: HostPageRenderResult) => void): RunApp {
  let settled = false;
  const entry: RunApp = {
    app,
    settle: (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    },
    bind: (host) => host,
    markFrame: frameMarker(widgetId),
  };
  entry.bind = runAppHost(widgetId, entry, (tools) => { entry.tools = tools; });
  return entry;
}

function RunAppView({ app }: { app: OpenApp }) {
  const entry = apps.get(app.id);
  if (!entry) return null;
  const { app: admitted } = entry;
  const server = view?.apps.entries?.servers.find(({ serverId }) => serverId === admitted.serverId);
  return (
    <div ref={entry.markFrame} className="h-full">
      <InspectorWidgetHostProvider bindResources={entry.bind}>
        <MCPAppsRenderer
          serverId={admitted.serverId}
          serverName={server?.name ?? admitted.serverId}
          toolCallId={app.id}
          toolName={admitted.toolName}
          toolState="output-available"
          toolInput={admitted.toolInput}
          toolOutput={admitted.toolOutput}
          toolResponseMetadata={null}
          resourceUri={admitted.resourceUri ?? ""}
          hostManagedPresentation
          minimalMode
          onCallTool={(name, params) => callHostTool(app.id, name, params)}
          onSendFollowUp={(text) => followUps.forward(app.id, text)}
          onInitialRenderOutcome={(outcome) => entry.settle({ mounted: true, bridgeInitialized: outcome === "ready", blank: false })}
        />
      </InspectorWidgetHostProvider>
    </div>
  );
}

const services: ClientPageServices = {
  ...NO_CLIENT_PAGE_SERVICES,
  renderApp: (app) => <RunAppView app={app} />,
};

const container = document.createElement("div");
container.id = "mcpjam-widget-root";
document.body.appendChild(container);
let uncaught: unknown;
const root = createRoot(container, { onUncaughtError: (error) => { uncaught = error; } });

/**
 * The run's client as a saved client, which the Playground hands its renderer
 * the same way, so an App gets the same host context and capabilities there.
 */
function savedClient(client: ClientPageClient): HostSnapshot {
  return {
    hostStyle: hostSnapshotFromStyle(presentation.hostStyle)?.hostStyle ?? DEFAULT_HOST_STYLE.id,
    mcpProfile: client.mcpProfile,
    hostContext: { ...client.hostContext },
  };
}

/** Draws the latest view; says why when the client page didn't load, which fails the run's setup. */
function draw(): string | undefined {
  if (!view) return undefined;
  uncaught = undefined;
  const theme = presented?.hostContext.theme ?? presentation.theme ?? "light";
  const saved = presented && savedClient(presented);
  flushSync(() => {
    for (const listener of listeners) listener();
    root.render(
      <HostCatalogProvider value={harnessCatalog}>
        <PreferencesStoreProvider themeMode={theme} themePreset="default">
          <HostStyledShell
            hostSnapshot={saved ?? hostSnapshotFromStyle(presentation.hostStyle)}
            activeHost={null}
            servers={null}
            themeMode={theme}
            className="run-host-shell"
          >
            <SavedClientProvider value={saved ?? null}>
              <ClientPage session={session} services={services} />
            </SavedClientProvider>
          </HostStyledShell>
        </PreferencesStoreProvider>
      </HostCatalogProvider>,
    );
  });
  document.documentElement.classList.toggle("dark", theme === "dark");
  if (container.querySelector("[data-client-page]")) return undefined;
  const cause = uncaught instanceof Error ? `: ${uncaught.message}` : "";
  return `The run page couldn't load the client page${cause}`;
}

function show(frame: ClientPageFrame): string | undefined {
  view = frame.view;
  presentation = frame.presentation;
  presented = frame.client;
  workspaceId = frame.presentation.sharedWorkspace?.id;
  return draw();
}

function renderWidget(opts: HostPageRenderOptions): Promise<HostPageRenderResult> {
  const client = opts.clientPage ? (JSON.parse(opts.clientPage) as { frame: ClientPageFrame; app: ClientPageApp }) : undefined;
  if (!client) {
    return Promise.resolve({ mounted: false, bridgeInitialized: false, blank: true, mountError: "The client page has no App document to show." });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => entry.settle({ mounted: true, bridgeInitialized: false, blank: false }), opts.renderTimeoutMs);
    const entry = admit(opts.widgetId, client.app, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    apps.set(opts.widgetId, entry);
    const failure = show(client.frame);
    if (failure) {
      apps.delete(opts.widgetId);
      entry.settle({ mounted: false, bridgeInitialized: false, blank: true, mountError: failure, setupFailure: true });
    }
  });
}

const viewRequests = new Map<string, AbortController>();

/** The run's view tools reach the App through its bridge and the proxy's WebMCP relay. */
async function viewTools(
  viewId: string,
  requestId: string,
  request: (tools: SandboxToolsRequester, signal: AbortSignal) => Promise<unknown>,
): Promise<ViewToolsPageResult> {
  const tools = apps.get(viewId)?.tools;
  if (!tools) return { kind: "replaced" };
  const controller = new AbortController();
  viewRequests.set(requestId, controller);
  try {
    return { kind: "result", result: await request(tools, controller.signal) };
  } finally {
    viewRequests.delete(requestId);
  }
}

window.__mcpjamViewTools = {
  list: (viewId, requestId) => viewTools(viewId, requestId, async (tools, signal) =>
    ({ tools: await listViewWebmcpTools(tools, { signal }) })),
  call: (viewId, requestId, name, args) => viewTools(viewId, requestId, (tools, signal) =>
    callViewWebmcpTool(tools, name, args, { signal })),
  cancel: (_viewId, requestId) => viewRequests.get(requestId)?.abort(),
};

window.__mcpjamHarness = {
  renderWidget,
  dismissWidget: (widgetId) => {
    const shown = apps.delete(widgetId);
    if (shown) draw();
    return shown;
  },
  selectWidget: (widgetId) => apps.has(widgetId),
  // The page's tabs are the session view's open Apps, which `showClientPage` brings.
  setAppTabs: () => undefined,
  waitForPendingFollowUps: followUps.waitForPending,
  updatePresentation: (value) => {
    presentation = value;
    workspaceId = value.sharedWorkspace?.id;
    draw();
  },
  showClientPage: show,
};
