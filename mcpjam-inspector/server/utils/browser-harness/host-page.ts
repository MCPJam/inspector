import "./strict-zod.js";
import { createViewToolsPage } from "../webmcp-view/view-tools-page.js";
import type { HarnessPresentation, RunWorkspaceIntent } from "../../../shared/unattended-workspace";
import { mountHarnessWorkspace } from "./host-workspace";
import type { RailAppTab } from "@/components/host-workspace/use-extension-rail";
/**
 * host-page.ts — page-side MCP Apps host runtime for the eval browser harness.
 *
 * This module is esbuild-bundled into a browser IIFE (see
 * `scripts/bundle-browser-harness.mjs`) and injected into the Playwright page
 * by `mcp-app-browser-harness.ts`. It runs the REAL production host bridge
 * (PR 1's `host-app-bridge.ts`) inside the page so a widget mounts and
 * handshakes exactly as it would in the live renderer — the eval harness gets
 * a faithful "did it render?" signal rather than an inert HTML snapshot.
 *
 * Division of labor:
 *   - PAGE (this module): mount the widget iframe, run the host AppBridge,
 *     complete the `ui/initialize` handshake, deliver tool input/result, and
 *     funnel app->host `tools/call` to Node via the `__mcpjamHostRpc` binding.
 *   - NODE (`mcp-app-browser-harness.ts`): Playwright lifecycle, screenshots,
 *     mouse/keyboard actions, byte budgets, classification, and the actual
 *     MCPClientManager dispatch behind `__mcpjamHostRpc`.
 *
 * Mount ordering: the host bridge MUST be listening before the guest's scripts
 * run, or the guest's `ui/initialize` request races ahead of the host and the
 * handshake never completes. We mount a blank iframe, connect the host bridge
 * to its (stable) contentWindow, THEN write the widget HTML into the same
 * document via `document.write` — which keeps the same contentWindow (unlike
 * re-assigning `srcdoc`, which navigates to a fresh window the captured
 * transport would no longer reach). This requires the sandbox to allow
 * same-origin (the default); the harness records `mount_failed` otherwise.
 */

import {
  createHostAppBridge,
  registerHostBridgeHandlers,
  resolveIframeSandboxPolicy,
  type HostBridgeCallbacks,
} from "@/components/chat-v2/thread/mcp-apps/host-app-bridge";
import { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  deliverToolData,
  settleToolData,
  type ToolDataDelivery,
} from "./tool-data-delivery";

type ReadResourceHandler = NonNullable<HostBridgeCallbacks["onReadResourceV2"]>;

const WIDGET_ROOT_ID = "mcpjam-widget-root";

const viewTools = createViewToolsPage();

export interface HostPageRenderOptions {
  enableViewTools?: boolean;
  presentation?: HarnessPresentation;
  widgetId: string;
  /** Widget resource HTML (already OpenAI-compat-injected by Node if needed). */
  html: string;
  /** An isolated document served by the run's browser route. */
  viewUrl?: string;
  /** Resolved host capabilities advertised in ui/initialize. */
  hostCapabilities: Record<string, unknown>;
  hostInfo: { name: string; version: string };
  /** SEP-1865 sandbox inputs; resolved to sandbox=/allow= here. */
  permissions?: Record<string, unknown>;
  sandboxAttrs?: string[];
  allowFeatures?: Record<string, string>;
  /** Tool input/output delivered to the widget after the handshake. */
  toolInput?: Record<string, unknown>;
  toolOutput?: unknown;
  /** Max wait for ui/initialize before reporting bridge_timeout. */
  renderTimeoutMs: number;
}

export interface HostPageRenderResult {
  mounted: boolean;
  bridgeInitialized: boolean;
  /** Structural blankness: the mounted document painted no visible content. */
  blank: boolean;
  mountError?: string;
  /** What happened to the tool data sent after the handshake. */
  toolData?: ToolDataDelivery;
}

interface ActiveWidget {
  updatePresentation: (value: HarnessPresentation) => void;
  iframe: HTMLIFrameElement;
  isolated: boolean;
  dispose: () => void;
}

const activeWidgets = new Map<string, ActiveWidget>();
const pendingFollowUpForwarding = new Set<Promise<void>>();
const followUpForwardingErrors: unknown[] = [];

async function waitForPendingFollowUps(): Promise<void> {
  while (pendingFollowUpForwarding.size > 0) {
    await Promise.all([...pendingFollowUpForwarding]);
  }
  if (followUpForwardingErrors.length > 0) {
    throw followUpForwardingErrors.shift();
  }
}

declare global {
  interface Window {
    __mcpjamSessionIntent?: (payload: {
      workspaceId: string;
      intent: RunWorkspaceIntent;
    }) => Promise<void>;
    __mcpjamAppTab?: (payload: {
      workspaceId: string;
      action: "select" | "close";
      id: string;
    }) => Promise<void>;
    /** exposeBinding installed by Node: dispatches app->host tools/call. */
    __mcpjamHostRpc?: (payload: {
      widgetId: string;
      name: string;
      args: Record<string, unknown>;
    }) => Promise<{ result?: unknown; error?: string }>;
    /**
     * exposeBinding installed by Node: forwards a widget's `ui/message`
     * follow-up text to the harness so the runner can drive it as a new model
     * turn (the run-side analogue of chat's `onSendFollowUp -> sendMessage`).
     */
    __mcpjamHostFollowUp?: (payload: {
      widgetId: string;
      text: string;
    }) => Promise<void>;
    __mcpjamHostReadResource?: (payload: {
      widgetId: string;
      params: Parameters<ReadResourceHandler>[0];
    }) => Promise<
      { result: Awaited<ReturnType<ReadResourceHandler>> } | { error: string }
    >;
    __mcpjamHostContext?: (payload: {
      widgetId: string;
      params: unknown;
    }) => Promise<{ _meta?: Record<string, unknown>; state: unknown }>;
    __mcpjamHarness: {
      renderWidget: (
        opts: HostPageRenderOptions,
      ) => Promise<HostPageRenderResult>;
      dismissWidget: (widgetId: string) => boolean;
      selectWidget: (widgetId: string) => boolean;
      /** The App's frame in this document, which the model input gate hit-tests. */
      appFrame: (widgetId: string) => HTMLIFrameElement | null;
      setAppTabs: (tabs: readonly RailAppTab[], activeId: string | null) => void;
      isBlank: (widgetId: string) => boolean;
      waitForPendingFollowUps: () => Promise<void>;
      updatePresentation: (value: HarnessPresentation, controlsOnly?: boolean) => void;
    };
  }
}

let workspace: ReturnType<typeof mountHarnessWorkspace> | undefined;
let currentWorkspaceId: string | undefined;
function ensureWorkspace() {
  if (workspace) return workspace;
  const root = document.createElement("div");
  root.id = WIDGET_ROOT_ID;
  document.body.appendChild(root);
  workspace = mountHarnessWorkspace(root, async (intent) => {
    if (currentWorkspaceId) {
      await window.__mcpjamSessionIntent?.({ workspaceId: currentWorkspaceId, intent });
    }
  }, async (action, id) => {
    if (currentWorkspaceId) await window.__mcpjamAppTab?.({ workspaceId: currentWorkspaceId, action, id });
  });
  return workspace;
}

/** Structural blank check: no rendered text and no painted element box.
 *  Uses `innerText` (rendered text only) — NOT `textContent`, which would
 *  include the widget's own inline <script> source and never look blank. */
function isDocumentBlank(doc: Document | null | undefined): boolean {
  if (!doc || !doc.body) return true;
  const text = (doc.body.innerText ?? "").trim();
  if (text.length > 0) return false;
  // Any non-script element with a non-trivial layout box counts as painted.
  const els = doc.body.querySelectorAll(
    "*:not(script):not(style):not(meta):not(link):not(title)",
  );
  for (const el of Array.from(els)) {
    const rect = (el as HTMLElement).getBoundingClientRect();
    if (rect.width > 1 && rect.height > 1) return false;
  }
  return true;
}

async function renderWidget(
  opts: HostPageRenderOptions,
): Promise<HostPageRenderResult> {
  // Resolve the outer iframe sandbox attributes with the SAME builder the
  // production SandboxedIframe uses (PR 1), so the grant surface matches.
  const policy = resolveIframeSandboxPolicy({
    sandboxAttrs: opts.sandboxAttrs,
    permissions: opts.permissions as never,
    allowFeatures: opts.allowFeatures,
  });

  if (!opts.viewUrl) {
    for (const id of Array.from(activeWidgets.keys())) {
      if (id !== opts.widgetId) dismissWidget(id);
    }
  }
  dismissWidget(opts.widgetId);

  const workspace = ensureWorkspace();
  currentWorkspaceId = opts.presentation?.sharedWorkspace?.id;
  workspace.openApp(opts.presentation ?? {});
  const root = workspace.panel;
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", policy.sandbox);
  if (policy.allow) iframe.setAttribute("allow", policy.allow);
  iframe.style.width = "100%";
  iframe.style.height = "100%";
  iframe.style.border = "0";
  iframe.style.background = "var(--background)";
  // Blank doc first so the host can attach its transport before the guest runs.
  iframe.srcdoc = "<!doctype html><html><head></head><body></body></html>";
  if (opts.viewUrl) {
    for (const widget of activeWidgets.values()) widget.iframe.hidden = true;
    root.append(iframe);
  } else {
    root.replaceChildren(iframe);
  }

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    iframe.addEventListener("load", finish, { once: true });
    // about:srcdoc loads ~immediately; guard against a missed load event.
    setTimeout(finish, 500);
  });

  const guestWindow = iframe.contentWindow;
  const guestDoc = iframe.contentDocument;
  if (!guestWindow || !guestDoc) {
    return {
      mounted: false,
      bridgeInitialized: false,
      blank: true,
      mountError:
        "iframe contentWindow/contentDocument unavailable (sandbox missing allow-same-origin?)",
    };
  }

  let initialized = false;
  let toolData: Promise<ToolDataDelivery> | undefined;
  const bridge = createHostAppBridge({
    hostInfo: opts.hostInfo,
    hostCapabilities: opts.hostCapabilities as never,
    sandbox: {},
    hostContext: {
      ...(opts.presentation?.theme ? { theme: opts.presentation.theme } : {}),
      "openai/modelContext": null,
    },
  });

  registerHostBridgeHandlers(bridge, {
    effectiveHostCapabilities: opts.hostCapabilities as never,
    getToolCallId: () => opts.widgetId,
    callbacks: {
      onUpdateModelContextV2: async (_id, params) => {
        const update = window.__mcpjamHostContext;
        if (!update) throw new Error("App context service unavailable");
        const result = await update({ widgetId: opts.widgetId, params });
        bridge.setHostContext({ "openai/modelContext": result.state });
        return { _meta: result._meta };
      },
      onAppInitialized: (b) => {
        initialized = true;
        // Deliver tool data so data-driven widgets actually paint, and keep
        // what happened to it: painting is not proof the widget took its data.
        toolData = deliverToolData(b, {
          toolInput: opts.toolInput,
          toolOutput: opts.toolOutput,
        });
      },
      onReadResourceV2: async (params) => {
        const readResource = window.__mcpjamHostReadResource;
        if (!readResource) throw new Error("Resource read binding unavailable");
        const out = await readResource({ widgetId: opts.widgetId, params });
        if ("error" in out) throw new Error(out.error);
        return out.result;
      },
      onCallTool: async (name, args) => {
        const rpc = window.__mcpjamHostRpc;
        if (!rpc) throw new Error("host RPC binding not installed");
        const out = await rpc({ widgetId: opts.widgetId, name, args });
        if (out.error) throw new Error(out.error);
        return out.result as never;
      },
      // `ui/message`: a widget asking the host to put a user message into the
      // chat. We forward it to Node (mirroring `onCallTool`) so the runner can
      // run it as a new turn, instead of silently dropping it.
      onSendFollowUp: (text) => {
        const forward = window.__mcpjamHostFollowUp;
        if (!forward) {
          followUpForwardingErrors.push(new Error("Host follow-up binding unavailable"));
          return;
        }
        const receipt = Promise.resolve().then(() =>
          forward({ widgetId: opts.widgetId, text }),
        ).then(
          () => undefined,
          (error: unknown) => {
            followUpForwardingErrors.push(error);
          },
        );
        pendingFollowUpForwarding.add(receipt);
        void receipt.then(() => pendingFollowUpForwarding.delete(receipt));
      },
    },
  });

  const transport = new PostMessageTransport(guestWindow, guestWindow);
  try {
    await bridge.connect(transport);
  } catch (err) {
    // Not yet registered in activeWidgets; remove the iframe so it doesn't
    // linger in the DOM.
    iframe.remove();
    return {
      mounted: false,
      bridgeInitialized: false,
      blank: true,
      mountError: err instanceof Error ? err.message : String(err),
    };
  }

  const detachViewTools = opts.enableViewTools ? viewTools.attach(opts.widgetId, iframe) : () => {};

  // Attach before executing the guest. A framed navigation keeps its
  // WindowProxy, so the App bridge can handshake from the isolated origin.
  try {
    if (opts.viewUrl) {
      iframe.src = opts.viewUrl;
      iframe.removeAttribute("srcdoc");
    } else {
      guestDoc.open();
      guestDoc.write(opts.html);
      guestDoc.close();
    }
  } catch (err) {
    // Close the connected bridge + drop the iframe so this failed render
    // doesn't leave an orphaned host bridge running.
    void bridge.close?.().catch?.(() => {});
    detachViewTools();
    iframe.remove();
    return {
      mounted: false,
      bridgeInitialized: false,
      blank: true,
      mountError: err instanceof Error ? err.message : String(err),
    };
  }

  activeWidgets.set(opts.widgetId, {
    iframe,
    isolated: !!opts.viewUrl,
    updatePresentation: (value) => {
      if (value.theme === "light" || value.theme === "dark")
        bridge.setHostContext({ theme: value.theme });
    },
    dispose: () => {
      detachViewTools();
      void bridge.close?.().catch?.(() => {});
      iframe.remove();
    },
  });

  // Wait for the handshake or the render timeout.
  const start = Date.now();
  while (!initialized && Date.now() - start < opts.renderTimeoutMs) {
    await new Promise((r) => setTimeout(r, 30));
  }

  return {
    mounted: true,
    bridgeInitialized: initialized,
    blank: !opts.viewUrl && isDocumentBlank(iframe.contentDocument),
    ...(toolData
      ? {
          toolData: await settleToolData(
            toolData,
            opts.renderTimeoutMs - (Date.now() - start),
          ),
        }
      : {}),
  };
}

function dismissWidget(widgetId: string): boolean {
  const w = activeWidgets.get(widgetId);
  if (!w) return false;
  w.dispose();
  activeWidgets.delete(widgetId);
  return true;
}

function selectWidget(widgetId: string): boolean {
  const active = activeWidgets.get(widgetId);
  if (!active) return false;
  for (const widget of activeWidgets.values()) widget.iframe.hidden = widget !== active;
  workspace?.openApp();
  return true;
}

function isBlank(widgetId: string): boolean {
  const w = activeWidgets.get(widgetId);
  if (!w) return true;
  return !w.isolated && isDocumentBlank(w.iframe.contentDocument);
}

// Paint host chrome before Node records its blank-screen baseline.
ensureWorkspace();
window.__mcpjamHarness = {
  renderWidget,
  dismissWidget,
  selectWidget,
  appFrame: (widgetId) => activeWidgets.get(widgetId)?.iframe ?? null,
  setAppTabs: (tabs, activeId) => ensureWorkspace().setAppTabs(tabs, activeId),
  isBlank,
  waitForPendingFollowUps,
  updatePresentation: (value, controlsOnly) => {
    currentWorkspaceId = value.sharedWorkspace?.id;
    if (controlsOnly || value.sharedWorkspace)
      document.documentElement.classList.toggle("dark", value.theme === "dark");
    workspace?.update(value, controlsOnly);
    for (const widget of activeWidgets.values())
      widget.updatePresentation(value);
  },
};
