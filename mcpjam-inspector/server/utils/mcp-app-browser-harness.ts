import { driveClientControl, type ScriptedClientAction } from "./browser-harness/drive-client-control";
import { ModelInputGate, OUTSIDE_APP } from "./browser-harness/model-input-gate";
import { appDocument, scriptedTarget } from "./browser-harness/app-frames";
import { listWorkspaceEntries, openWorkspaceEntry, recordedAppPanelControl, workspaceEntryFor, type WorkspaceEntry } from "./browser-harness/host-controls";
import { ClientPageSetupError, type ClientPageRun, type PageHostIntent } from "./browser-harness/client-page-run";
import { DEFAULT_BROWSER_HOST_CAPABILITIES } from "./browser-host-capabilities.js";
import { MAX_RECORDED_APP_BROWSER_STEPS } from "@mcpjam/sdk/contract";
import { HarnessViewDocument } from "./browser-harness/view-document.js";
import { VIEW_ACTION_TIMEOUT_MS } from "./webmcp-view/action-queue.js";
import { AppCallCollector, type CollectedAppCalls, type RunningAppCall } from "./browser-harness/app-call-collector";
import { PluginWorkspaceRecorder } from "./plugin-workspace-recorder.js";
import type { PluginWorkspaceRecording } from "../../shared/plugin-workspace-recording.js";
import { McpAppViewTools, type ViewToolCallRecord } from "./mcp-app-view-tools.js";
import { WEBMCP_RELAY_SOURCE } from "./webmcp-view/webmcp-relay-source.js";
import { WEBMCP_VIEW_POLYFILL_JS } from "./webmcp-view/webmcp-view-polyfill.js";
import { randomUUID } from "node:crypto";
import { WidgetNetworkObservation, rehearseVisibleResult } from "./browser-harness/reviewer-rehearsal.js";
import type { EmulatorWidgetReceipt, MCPClientManager, MCPReadResourceResult } from "@mcpjam/sdk";
import { isCallToolResultError } from "@mcpjam/sdk";
import { MODEL_CONTEXT_POLICY_DEFAULTS } from "@mcpjam/sdk/host-config/internal";
import {
  parsePluginModelContext,
  type PluginContextSnapshot,
} from "../../shared/plugin-model-context.js";
import { createHash } from "node:crypto";
import { cspSourceMatchesUrl, injectCspMeta, pushBoundedDiagnostic, retainedAppHostPolicy } from "./browser-harness/view-policy";
import {
  parseSnapshotElements, SNAPSHOT_ATTRIBUTE_TIMEOUT_MS, SNAPSHOT_MAX_CHARS, type WidgetSnapshot,
} from "./browser-harness/widget-snapshot";
export {
  cspSourceMatchesUrl, injectCspMeta, pushBoundedDiagnostic,
  MAX_DIAGNOSTIC_ENTRIES, MAX_DIAGNOSTIC_ENTRY_CHARS,
} from "./browser-harness/view-policy";
export { parseSnapshotElements, type SnapshotElement, type WidgetSnapshot } from "./browser-harness/widget-snapshot";
import type { HarnessPresentation, RunAppTab, RunWorkspaceIntent } from "../../shared/unattended-workspace";
/**
 * mcp-app-browser-harness.ts — headless-Chromium host harness for MCP App evals.
 *
 * Browser-rendered MCP App eval PR 3. Mounts a widget's UI resource in a real
 * (headless Playwright) browser running the production host bridge (PR 1, via
 * the esbuild-bundled `host-page.ts`) so the eval can answer two questions an
 * inert HTML snapshot never could:
 *
 *   1. Renderability — did the widget actually mount + handshake + paint?
 *      (`renderWidget` → {@link WidgetRenderObservation}).
 *   2. User-mimicry — can a driver click/type and observe the next state, with
 *      widget-initiated `tools/call` captured? (`executeAction`).
 *
 * Lifecycle: one harness per eval iteration. Construction is cheap; Chromium is
 * launched lazily on the first `renderWidget` so prompt-only / server-tool-only
 * iterations pay zero browser cost. If Chromium is not installed the harness
 * throws {@link ChromiumNotInstalledError}; the eval runner catches it, records
 * `browser_unavailable`, and falls back to the HTML snapshot path.
 *
 * Isolation: each harness uses a fresh `BrowserContext` (no shared cookies /
 * storage), downloads off, no granted permissions, a one-tab limit, and a
 * default-deny network route with a small allowlist.
 */

import { existsSync } from "fs";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type {
  Browser,
  BrowserContext,
  Frame,
  FrameLocator,
  Page,
} from "playwright";
import type {
  ScriptedStep,
  StepAssertion,
} from "@/shared/scripted-steps";
import {
  buildSandboxProxyWidgetCsp,
} from "./sandbox-proxy-csp";
import { sanitizeDomain } from "./sandbox-csp-policy";
import {
  HARNESS_CLIENT_CONTROL_BUNDLE,
  HARNESS_CLIENT_CONTROL_CSS,
  HARNESS_CLIENT_PAGE_BUNDLE,
  HARNESS_PAGE_BUNDLE,
} from "./browser-harness/HarnessPageBundle.generated";
import { withAbort } from "./harness/forwarding/execution-gate";
import type { ToolDataDelivery } from "./browser-harness/tool-data-delivery";
import {
  ensureLocalChromiumInstalled,
  isChromiumInstalled,
} from "./browser-rendering-setup";
import { HOSTED_MODE } from "../config";
import { isBlockedEgressHost } from "./hosted-egress-guard";
import { logger } from "./logger";
import {
  isWidgetToolBlocked,
  RESOURCE_READS_DISABLED_MESSAGE,
} from "@mcpjam/sdk/widget-runtime";

export { isChromiumInstalled };

const BROWSER_CLOSE_TIMEOUT_MS = 5_000;

async function waitForClose(task: Promise<unknown> | undefined): Promise<void> {
  if (!task) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task.catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, BROWSER_CLOSE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/* ------------------------------------------------------------------ *
 * Contract types
 * ------------------------------------------------------------------ */

export type WidgetRenderStatus =
  | "rendered"
  | "no_ui_resource"
  | "resource_read_failed"
  | "mount_failed"
  | "bridge_timeout"
  | "render_error"
  | "blank_screenshot"
  | "screenshot_failed"
  | "browser_unavailable";

export interface WidgetRenderObservation {
  pluginWorkspace?: PluginWorkspaceRecording;
  toolCallId: string;
  toolName: string;
  serverId: string;
  status: WidgetRenderStatus;
  resourceUri?: string;
  bridgeInitialized?: boolean;
  /** Raw screenshot bytes (base64 PNG/JPEG). PR 6 uploads this to a blob. */
  screenshotBase64?: string;
  consoleErrors?: string[];
  blockedRequests?: string[];
  networkObservation?: EmulatorWidgetReceipt["network"];
  /** `ui/message` follow-ups a widget emitted DURING render (auto-send-on-
   *  render). The runner drains these as model-continuation turns. Distinct
   *  from render-time tool calls, which are not action results and are dropped. */
  followUps?: string[];
  elapsedMs: number;
  ts: number;
}

/** A Computer Use action subset the harness can apply via Playwright. */
export interface BrowserActionSpec {
  action:
    | "screenshot"
    | "left_click"
    | "double_click"
    | "right_click"
    | "mouse_move"
    | "type"
    | "key"
    | "scroll"
    | "wait";
  coordinate?: [number, number];
  text?: string;
  scrollDirection?: "up" | "down" | "left" | "right";
  scrollAmount?: number;
  duration?: number;
}

export interface WidgetToolCall {
  name: string;
  args: Record<string, unknown>;
  /** False when the call threw (`error`) or its result has `isError: true`. */
  ok: boolean;
  error?: string;
  elapsedMs: number;
  /**
   * Raw MCP `CallToolResult` the server returned, one with `isError: true`
   * included; absent when the call threw. Carried so the eval trace can render
   * the widget call's output and so a model-visible call can be normalized into
   * the model's context. Sanitized at the trace boundary; never sent to the
   * model without the `_meta`/`structuredContent` scrub (see
   * `scrubMetaAndStructuredContentFromToolResult`).
   */
  result?: unknown;
  /**
   * SEP-1865 `_meta.ui.visibility` for the called tool, resolved at dispatch.
   * `undefined` ⇒ the spec default `["model", "app"]` (model-visible). An
   * explicit `["app"]` marks a UI-only call that must NOT enter model context.
   */
  visibility?: Array<"model" | "app">;
}

export interface BrowserActionResult {
  pluginWorkspace?: PluginWorkspaceRecording;
  action: BrowserActionSpec;
  /** base64 screenshot after the action settled (within the byte budget). */
  screenshotBase64?: string;
  widgetToolCalls: WidgetToolCall[];
  elapsedMs: number;
  appFollowUpQueued?: true;
  /**
   * Set when a budget/limit forced a no-op. One of `"no_rendered_widget"`,
   * `"step_budget_exceeded"` (per-widget step cap hit — widget force-dismissed),
   * `"screenshot_budget_exceeded"` (per-iteration screenshot cap hit — widget
   * left mounted), or `"outside_app"` (the input would land outside the App).
   */
  note?: string;
}

const MAX_RETAINED_WIDGETS = 12;
/** Per-step Playwright action/assertion timeout. Bounds a failing locator so a
 *  bad selector fails the step instead of hanging the whole run. */
const SCRIPTED_STEP_TIMEOUT_MS = 4_000;
/** Why a widget check's host click on a sidebar or side panel entry fails. */
export const WIDGET_CHECK_OPENS_NO_APP = "A widget check can't open an App from the sidebar. Open it from a script or persona step.";

/** Result of one scripted interaction step (PR: Widget interaction checks). */
export interface ScriptedStepResult {
  pluginWorkspace?: PluginWorkspaceRecording;
  step: ScriptedStep;
  /** Action steps: executed without error. Assert steps: assertion held. */
  ok: boolean;
  /** Failure detail for a failed assertion or an action that errored. */
  reason?: string;
  /** base64 screenshot after the step settled. */
  screenshotBase64?: string;
  /** Widget→host tool calls drained DURING this step (caller accumulates). */
  widgetToolCalls: WidgetToolCall[];
  /** `ui/message` follow-up text the widget emitted DURING this step, in order. */
  followUps: string[];
  elapsedMs: number;
  /** How long the step waited, after its action, for the app's tool calls. */
  appCallWaitMs?: number;
  /** Calls the action started that were still running when the step stopped waiting; a later step collects them. */
  appCallsRunning?: RunningAppCall[];
  /** How many of `widgetToolCalls` an earlier action started: they ended after its wait. */
  earlierAppCalls?: number;
  /** `"no_rendered_widget"` when no widget is mounted. */
  note?: string;
}

export interface HarnessBudgets {
  /** Per-rendered-widget cap on `executeAction` calls before forced dismiss. */
  maxBrowserStepsPerWidget: number;
  /** Hard cap on a screenshot's bytes; re-encoded as lower-quality JPEG if over. */
  screenshotMaxBytes: number;
  /** After each action, wait min(network idle, this) + 50ms before screenshot. */
  settleTimeoutMs: number;
  /** How long after an action starts it may wait for the app tool calls it made, if longer than `settleTimeoutMs`. */
  appCallTimeoutMs: number;
  /** During render, wait this long for iframe load + bridge init. */
  renderTimeoutMs: number;
  /**
   * After the bridge handshakes, wait up to this long for the widget to
   * actually PAINT before snapshotting. Handshaking is not painting:
   * data-driven widgets (e.g. Excalidraw) only render after they receive tool
   * data and fetch their code from a CDN, so without this the classifier races
   * the first paint and renderability becomes a function of CDN cache warmth.
   * Returns as soon as the widget paints, so only genuinely-blank widgets wait
   * the full budget.
   */
  paintTimeoutMs: number;
  /** Circuit breaker: total screenshots per iteration. */
  totalScreenshotsPerIteration: number;
}

export const DEFAULT_HARNESS_BUDGETS: HarnessBudgets = {
  maxBrowserStepsPerWidget: MAX_RECORDED_APP_BROWSER_STEPS,
  screenshotMaxBytes: 256 * 1024,
  settleTimeoutMs: 2000,
  // A call an action made is part of its result, and real servers often take
  // several seconds, so the settle budget is no bound for it. With view tools
  // or retained Apps an action runs as a view action, cut off at 30 s with its
  // App dismissed, so the wait ends 5 s inside that, leaving time for the
  // screenshot. A call still running then is reported, and a later action
  // collects its record.
  appCallTimeoutMs: VIEW_ACTION_TIMEOUT_MS - 5_000,
  renderTimeoutMs: 3000,
  paintTimeoutMs: 8000,
  totalScreenshotsPerIteration: 60,
};

/** Fixed viewport at 1x CSS pixels — the model's coordinate space == screenshot
 *  pixel space. deviceScaleFactor MUST stay 1 (HiDPI scaling is the #1 cause of
 *  off-by-N click misses with Computer Use). */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;

export class ChromiumNotInstalledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChromiumNotInstalledError";
  }
}

export interface RenderWidgetInput {
  toolCallId: string;
  toolName: string;
  serverId: string;
  /** Widget resource HTML (OpenAI-compat injected upstream if required). */
  html: string;
  resourceUri?: string;
  toolInput?: Record<string, unknown>;
  toolOutput?: unknown;
  /** SEP-1865 sandbox inputs forwarded to the in-page policy resolver. */
  permissions?: Record<string, unknown>;
  sandboxAttrs?: string[];
  allowFeatures?: Record<string, string>;
  /**
   * Widget-declared CSP (normalized from the UI resource's `_meta.ui.csp` /
   * legacy `_meta["openai/widgetCSP"]`, same shape as the SDK's
   * `WidgetCspMeta`). Enforced two ways for this widget's mount lifetime: the
   * harness injects the production sandbox proxy's exact widget-declared policy
   * as an in-iframe `<meta>` CSP (directive-precise — fetch vs script/font/img
   * vs frame; see {@link buildSandboxProxyWidgetCsp}), and the network route
   * additionally treats these origins as a coarse "may egress" allowlist.
   * Omitted/empty yields the SEP restrictive default (`default-src 'none'`).
   */
  cspMeta?: {
    connect_domains?: string[];
    resource_domains?: string[];
    frame_domains?: string[];
  };
  /** Keep the widget mounted for subsequent executeAction calls. */
  keepMounted?: boolean;
}

type ResourceReadParams = Parameters<MCPClientManager["readResource"]>[1];

export interface McpAppBrowserHarnessOptions {
  enableViewTools?: boolean;
  observeWidgetNetwork?: boolean;
  onViewToolCall?: (call: ViewToolCallRecord) => void;
  /** Admit a host-accepted `ui/message` to the owning session queue. */
  onFollowUp?: (text: string, signal?: AbortSignal) => Promise<void> | void;
  /** Current host transcript/appearance. Pure data; never an execution callback. */
  getWorkspacePresentation?: () => HarnessPresentation;
  onWorkspaceIntent?: (intent: RunWorkspaceIntent) => Promise<void>;
  canOpenWorkspaceApps?: boolean;
  /** The shared workspace draws the client page (`client-page-swarms`). */
  clientPage?: ClientPageRun;
  /** An App is about to show, so a panel the page shows in its place, such as settings, gives way; true when one did. */
  onShowApp?: () => boolean;
  /** Dispatch a widget-initiated tools/call (app->host). */
  callTool: (
    serverId: string,
    name: string,
    args: Record<string, unknown>,
    isCurrentView?: () => boolean,
    widgetId?: string,
  ) => Promise<unknown>;
  /** Read through the authenticated connection that produced the widget. */
  readResource: (
    serverId: string,
    params: ResourceReadParams,
  ) => Promise<MCPReadResourceResult>;
  /**
   * Resolve the SEP-1865 `_meta.ui.visibility` for a tool at dispatch time, so
   * the runner can route model-visible calls into model context and keep
   * app-only calls (refresh buttons, form submits) out of it. Returning
   * `undefined` (or omitting the option) means "unknown" — the runner treats
   * that as the spec default `["model", "app"]`.
   */
  resolveToolVisibility?: (
    serverId: string,
    name: string,
  ) => Array<"model" | "app"> | undefined |
    Promise<Array<"model" | "app"> | undefined>;
  /** Host capabilities advertised in ui/initialize. Sensible default below. */
  hostCapabilities?: Record<string, unknown>;
  blockModelOnlyCalls?: boolean;
  hostInfo?: { name: string; version: string };
  viewport?: { width: number; height: number };
  budgets?: Partial<HarnessBudgets>;
  /** Extra http(s) origins to allow through the default-deny network route. */
  allowOrigins?: string[];
  /**
   * Block egress to loopback/RFC-1918/CGNAT/ULA ranges (the SSRF guard's
   * private-network tier). Link-local + cloud-metadata are blocked regardless.
   * Defaults to {@link HOSTED_MODE}: on for our servers, off for local dev so a
   * widget can still reach a localhost MCP server.
   */
  blockPrivateNetworks?: boolean;
}

// The SSRF host check lives in `hosted-egress-guard` — the harness is one of
// two callers (the hosted conformance routes are the other), and that module
// carries no Playwright/bundle dependencies, so a route can import the guard
// without dragging the harness in. Re-exported here so existing callers and
// tests keep their import path.
export { isBlockedEgressHost };

// Paint detection (see `waitForWidgetPaint`) compares whole-frame PNG
// screenshots byte-for-byte. Chromium encodes identical pixels to identical
// bytes, so a plain Buffer compare is a reliable "did these two frames differ"
// test — no image decoding, and therefore no native-image dependency dragged
// into the server bundle.
function framesEqual(a: Buffer | null, b: Buffer | null): boolean {
  return !!a && !!b && a.length === b.length && a.equals(b);
}

interface MountedWidget {
  resourceUri?: string;
  serverId: string;
  title: string;
  actionCount: number;
}

export class McpAppBrowserHarness {
  private isHostBindingSource(source: { page: Page; frame: Frame }) {
    return source.page === this.page && source.frame === this.page?.mainFrame() &&
      this.viewDocument.ownsHostUrl(source.frame.url());
  }
  private readonly viewDocument = new HarnessViewDocument();
  private readonly modelInput = new ModelInputGate();
  private readonly workspaceRecorder = new PluginWorkspaceRecorder();
  private readonly opts: McpAppBrowserHarnessOptions;
  private readonly budgets: HarnessBudgets;
  private readonly viewport: { width: number; height: number };

  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private launchPromise: Promise<void> | null = null;
  private closing = false;
  private disposePromise: Promise<void> | null = null;
  private videoPromise: Promise<Buffer | null> | null = null;
  private renderTail: Promise<unknown> = Promise.resolve();
  private readonly renderReceipts = new Map<
    string,
    { fingerprint: string; result: Promise<WidgetRenderObservation> }
  >();
  /**
   * Screenshot of the empty host page, captured once before the first widget
   * mounts. The host background + viewport are invariant, so this is the
   * "nothing painted" reference every render's paint check diffs against. A
   * widget that paints anything diverges from it; one that paints nothing
   * stays identical to it (→ blank_screenshot).
   */
  private blankReference: Buffer | null = null;

  private readonly modelContexts = new Map<string, PluginContextSnapshot>();
  /** Current run-owned bytes only; closed Apps cannot contribute to future turns. */
  getModelContexts() {
    return [...this.modelContexts]
      .filter(([id]) => this.mounted.has(id))
      .flatMap(([instanceId, snapshot]) =>
        snapshot.state
          ? [{ instanceId, generation: 1, ...structuredClone(snapshot.state) }]
          : [],
      );
  }
  private readonly mounted = new Map<string, MountedWidget>();
  /**
   * CSP sources declared by the CURRENTLY mounted widget (renderWidget sets,
   * unmount/dispose clear). Lives on the instance — not closed over at launch —
   * because the network route outlives any single widget while the allowlist
   * must follow the widget. Fail-closed: between widgets this is empty and the
   * gate falls back to loopback + configured `allowOrigins` only.
   */
  private widgetCspSources: string[] = [];
  private activeWidgetId: string | null = null;

  private get retainsWidgets(): boolean {
    return !!this.opts.getWorkspacePresentation?.()?.sharedWorkspace;
  }
  private get clientPage() {
    return this.retainsWidgets ? this.opts.clientPage : undefined;
  }
  private consoleErrors: string[] = [];
  private blockedRequests: string[] = [];
  private widgetNetwork?: WidgetNetworkObservation;
  private readonly appCalls = new AppCallCollector<WidgetToolCall>();
  /** In-flight app->host RPC count, so an action waits for slow tool calls. */
  private pendingRpcCount = 0;
  /**
   * `ui/message` follow-up text emitted by widgets, drained per action (like
   * {@link appCalls}). The runner replays each as a new user turn.
   */
  private followUpBuffer: string[] = [];
  private screenshotCount = 0;
  /**
   * Temp dir Playwright writes this iteration's `.webm` replay into. Created in
   * `ensureLaunched`; deleted in `dispose`. `null` until the harness launches
   * (prompt-only iterations never record).
   */
  private videoDir: string | null = null;
  /**
   * Wall-clock (`Date.now()`) the replay recording started — stamped right after
   * the recording context is created in `ensureLaunched`. The seam that lets the
   * replay UI map an artifact's `ts` to a video position
   * (`videoOffsetMs = step.ts - recordingStartedAt`). `null` until launch.
   */
  private recordingStartedAt: number | null = null;
  /**
   * Memoized terminal-artifact collection. `collectVideo()` runs at most once
   * effectively: after the first call `videoCollected` is set and the cached
   * `videoBytes` (bytes or `null`) is returned, so repeat calls and a later
   * `dispose()` are safe no-ops. This is the idempotency the runner relies on.
   */
  private videoCollected = false;
  private videoBytes: Buffer | null = null;
  /** SSRF guard's private-network tier (see {@link isBlockedEgressHost}). */
  private readonly blockPrivateNetworks: boolean;
  private readonly pendingFollowUpReceipts = new Map<Promise<void>, AbortController>();
  private followUpAdmissionsAborted = false;

  readonly viewTools: McpAppViewTools;
  constructor(opts: McpAppBrowserHarnessOptions) {
    this.opts = opts;
    this.budgets = { ...DEFAULT_HARNESS_BUDGETS, ...(opts.budgets ?? {}) };
    this.viewport = opts.viewport ?? { ...DEFAULT_VIEWPORT };
    this.blockPrivateNetworks = opts.blockPrivateNetworks ?? HOSTED_MODE;
    this.viewTools = new McpAppViewTools({
      onCall: opts.onViewToolCall,
      recordCall: (viewId) => this.workspaceRecorder.beginCall(viewId),
      enabled: opts.enableViewTools === true, page: () => this.page,
      mount: () => { const viewId = this.getMountedWidgetId(); const mount = viewId ? this.mounted.get(viewId) : null; return viewId && mount ? { viewId, serverId: mount.serverId, resourceUri: mount.resourceUri } : null; },
      dismiss: id => this.unmount(id),
      beginAction: (viewId) => { this.appCalls.begin(viewId); this.followUpBuffer = []; },
      drain: async (followUpSignal) => {
        const { records: widgetToolCalls } = await this.drainAfterAction();
        if (followUpSignal) await this.waitForFollowUpReceipts(followUpSignal, false);
        return { widgetToolCalls, followUps: this.followUpBuffer.splice(0) };
      },
    });
  }

  hasRenderedWidget(): boolean {
    return this.mounted.size > 0;
  }

  async waitForFollowUpReceipts(signal?: AbortSignal, cancelOnAbort = true): Promise<boolean> {
    while (true) {
      if (signal?.aborted) {
        if (cancelOnAbort) this.cancelPendingFollowUpReceipts(signal);
        return false;
      }
      const pagePending = this.page?.evaluate(() =>
        (globalThis as typeof globalThis & { __mcpjamHarness: HarnessPageApi })
          .__mcpjamHarness.waitForPendingFollowUps(),
      ) ?? Promise.resolve();
      const pending = Promise.all([
        pagePending,
        ...this.pendingFollowUpReceipts.keys(),
      ]);
      if (!signal) {
        await pending;
      } else {
        const completed = await new Promise<boolean>((resolve, reject) => {
          const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            resolve(false);
          };
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) {
            onAbort();
            return;
          }
          void pending.then(
            () => {
              signal.removeEventListener("abort", onAbort);
              resolve(true);
            },
            (error: unknown) => {
              signal.removeEventListener("abort", onAbort);
              reject(error);
            },
          );
        });
        if (!completed) {
          if (cancelOnAbort) this.cancelPendingFollowUpReceipts(signal);
          return false;
        }
      }
      if (signal?.aborted) {
        if (cancelOnAbort) this.cancelPendingFollowUpReceipts(signal);
        return false;
      }
      if (this.pendingFollowUpReceipts.size === 0) return true;
    }
  }

  private cancelPendingFollowUpReceipts(signal: AbortSignal): void {
    this.followUpAdmissionsAborted = true;
    for (const controller of this.pendingFollowUpReceipts.values()) {
      controller.abort(signal.reason);
    }
  }

  /** Wall-clock the replay recording started, or `null` before launch. The
   *  replay origin for per-artifact `videoOffsetMs` math. */
  getRecordingStartedAt(): number | null {
    return this.recordingStartedAt;
  }

  /** The active App's tool-call id, even when other Apps remain mounted. */
  getMountedWidgetId(): string | null {
    return this.activeWidgetId;
  }

  isWidgetMounted(id: string): boolean {
    return this.mounted.has(id);
  }

  /**
   * The mounted Apps as the client page's tabs list them. The active App is the
   * one the last render, step or action named: the side panel shows it, and
   * only its own calls reach the host; the others stay mounted, hidden.
   */
  openApps() {
    return [...this.mounted].map(([id, { serverId, title }]) => ({ id, serverId, title, active: id === this.activeWidgetId }));
  }

  async showClientPage(): Promise<void> {
    if (this.page) await this.clientPage?.show(this.page);
  }

  async showMountedApp(id: string): Promise<boolean> {
    if (!this.mounted.has(id) || this.closing) return false;
    await this.selectMountedWidget(id, true);
    return true;
  }

  hasRetainedAppCapacity(): boolean {
    return this.retainsWidgets && !this.closing && this.mounted.size < MAX_RETAINED_WIDGETS;
  }

  private async selectMountedWidget(id: string, reveal = false): Promise<void> {
    const panelClosed = this.opts.onShowApp?.() ?? false;
    if (!this.page || (this.activeWidgetId === id && !reveal && !panelClosed)) return;
    const selected = await this.page.evaluate((widgetId) =>
      (globalThis as typeof globalThis & { __mcpjamHarness: HarnessPageApi })
        .__mcpjamHarness.selectWidget(widgetId), id);
    if (!selected || !this.mounted.has(id)) throw new Error("The selected App is no longer mounted.");
    this.activeWidgetId = id;
    await this.updateAppTabs();
  }

  private async updateAppTabs(): Promise<void> {
    if (!this.retainsWidgets || !this.page) return;
    if (this.clientPage) return this.showClientPage();
    const catalog = this.opts.getWorkspacePresentation?.().appCatalog?.servers;
    const titles = new Map<string, number>();
    for (const { title } of this.mounted.values()) titles.set(title, (titles.get(title) ?? 0) + 1);
    const tabs: RunAppTab[] = [...this.mounted].map(([id, { title, serverId }]) => ({
      id, title, serverId, kind: "app", loading: false, failed: false,
      serverName: catalog?.find((server) => server.serverId === serverId)?.name ?? serverId,
      ambiguous: (titles.get(title) ?? 0) > 1,
    }));
    await this.page.evaluate(({ tabs, activeId }) =>
      (globalThis as typeof globalThis & { __mcpjamHarness: HarnessPageApi })
        .__mcpjamHarness.setAppTabs(tabs, activeId), { tabs, activeId: this.activeWidgetId });
  }

  /* ---- launch ---- */

  // Overridable for tests (force the binary-missing path without uninstalling
  // Chromium). Prefer the runtime `playwright` package; fall back to
  // `playwright-core` (present transitively).
  protected async loadChromium(): Promise<{
    executablePath: () => string;
    launch: (opts: { headless: boolean; args?: string[] }) => Promise<Browser>;
  }> {
    try {
      return (await import("playwright")).chromium;
    } catch {
      return (await import("playwright-core")).chromium;
    }
  }

  private async ensureLaunched(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.closing) throw new Error("Widget browser is closing");
    // A page is assigned before its bindings are installed. Waiting for the
    // entire initialization also prevents parallel tools from launching twice
    // and overwriting each other's context/page fields.
    this.launchPromise ??= this.launch();
    await (signal ? withAbort(this.launchPromise, signal) : this.launchPromise);
    if (this.closing) throw new Error("Widget browser is closing");
  }

  private clientControlReady = false;
  private clientDecisionPending: Promise<void> | undefined;

  private async waitForClientDecision(): Promise<void> {
    while (this.clientDecisionPending) await this.clientDecisionPending;
  }

  async rehearseReadOnlyCase(tool: string, expected: string | undefined, invoke: () => Promise<{ text: string; successful: boolean }>, signal: AbortSignal) {
    await this.ensureLaunched(signal);
    signal.throwIfAborted();
    if (!this.page || this.mounted.size || !this.viewDocument.ownsHostUrl(this.page.url())) throw new Error("Reviewer rehearsals require an isolated emulator page.");
    const state = await rehearseVisibleResult(this.page, tool, expected, invoke);
    return { state, screenshot: await this.captureScreenshot() };
  }

  async showWorkspace(controlsOnly = false): Promise<void> {
    await this.ensureLaunched();
    if (this.clientPage) return this.showClientPage();
    const presentation = this.opts.getWorkspacePresentation?.() ?? {};
    await this.page?.evaluate(({ value, controls }) => {
      (globalThis as typeof globalThis & { __mcpjamHarness: HarnessPageApi })
        .__mcpjamHarness.updatePresentation(value, controls);
    }, { value: presentation, controls: controlsOnly });
  }

  /** The sidebar's and side panel's App entries, and the client page's App parts, for the persona, a script or an agent step to use. */
  workspaceEntries(): WorkspaceEntry[] {
    const presentation = this.opts.getWorkspacePresentation?.();
    return this.opts.canOpenWorkspaceApps && this.opts.onWorkspaceIntent && presentation?.sharedWorkspace && !this.closing
      ? listWorkspaceEntries(presentation, this.clientPage && { controls: this.clientPage.hostControls() }) : [];
  }

  /** A page control's intent, which goes through the run's session as the person's would. */
  private async actOnClientPage(intent: PageHostIntent): Promise<void> {
    if (!this.page || !this.clientPage) throw new Error("The client page is not showing.");
    await this.clientPage.act(this.page, intent);
  }

  /** The intent path a click on a sidebar or side panel entry takes, shared with host steps. */
  private async openWorkspaceIntent(intent: RunWorkspaceIntent): Promise<void> {
    await this.opts.onWorkspaceIntent?.(intent);
    await this.showWorkspace(!this.retainsWidgets && this.clientControlReady);
  }

  async performClientAction(action: ScriptedClientAction, signal?: AbortSignal): Promise<void> {
    if (this.clientDecisionPending) throw new Error("A client decision is already pending.");
    let finishDecision!: () => void;
    this.clientDecisionPending = new Promise<void>((resolve) => {
      finishDecision = resolve;
    });
    try {
      await this.ensureLaunched(signal);
      // Never the model's page: a decision drawn beside its App is one its
      // own clicks could make. Decisions go to a separate decision page.
      if (!this.page || this.retainsWidgets || this.mounted.size > 0) {
        throw new Error("Client decisions require an isolated page.");
      }
      if (!this.clientControlReady) {
        await this.page.addStyleTag({ content: HARNESS_CLIENT_CONTROL_CSS });
        await this.page.addScriptTag({ content: HARNESS_CLIENT_CONTROL_BUNDLE });
        this.clientControlReady = true;
      }
      signal?.throwIfAborted();
      await this.showWorkspace(true);
      await driveClientControl(this.page, action, signal);
    } finally {
      this.clientDecisionPending = undefined;
      finishDecision();
    }
  }

  private async launch(): Promise<void> {
    const chromium = await this.loadChromium();

    let executablePath: string | undefined;
    try {
      executablePath = chromium.executablePath();
    } catch {
      executablePath = undefined;
    }
    if (!executablePath || !existsSync(executablePath)) {
      await ensureLocalChromiumInstalled({ reason: "render" });
      try {
        executablePath = chromium.executablePath();
      } catch {
        executablePath = undefined;
      }
    }

    if (!executablePath || !existsSync(executablePath)) {
      throw new ChromiumNotInstalledError(
        "Chromium is not installed for Playwright. Run `npx playwright install chromium`.",
      );
    }

    try {
      // `--no-sandbox` is required when running as root (CI / containers);
      // `--disable-dev-shm-usage` avoids /dev/shm exhaustion crashes there.
      this.browser = await chromium.launch({
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Executable doesn't exist|please run|install/i.test(msg)) {
        throw new ChromiumNotInstalledError(msg);
      }
      throw err;
    }

    // Record a `.webm` of the iteration for replay. Best-effort: if the temp
    // dir can't be made we simply skip recording (collectVideo → null) rather
    // than failing the whole render path.
    try {
      this.videoDir = await mkdtemp(join(tmpdir(), "mcpjam-eval-video-"));
    } catch {
      this.videoDir = null;
    }

    // Fresh, locked-down context per iteration.
    this.context = await this.browser.newContext({
      viewport: this.viewport,
      deviceScaleFactor: 1,
      acceptDownloads: false,
      permissions: [],
      // Replay video. `size` MUST match the viewport so the recording's pixel
      // space lines up with the captured screenshots / click coordinates.
      ...(this.videoDir
        ? { recordVideo: { dir: this.videoDir, size: this.viewport } }
        : {}),
    });
    // Recording begins when the context is created — stamp the origin so the
    // replay UI can map each artifact's `ts` to a video offset. Only meaningful
    // when a video dir was set; harmless otherwise.
    this.recordingStartedAt = Date.now();

    // COARSE default-deny egress backstop: loopback + configured origins
    // (static for the harness lifetime) + the mounted widget's declared CSP
    // origins as one flat union (per-widget, see `widgetCspSources`). This is
    // intentionally directive-blind — the injected in-iframe `<meta>` CSP does
    // the connect/resource/frame separation; the route just decides whether a
    // request may leave the machine, and records the rest. Non-network schemes
    // (data:, blob:, about:) pass through.
    const allowOrigins = new Set(this.opts.allowOrigins ?? []);
    await this.context.route("**/*", async (route) => {
      if (await this.viewDocument.serve(route)) return;
      const url = route.request().url();
      if (
        url.startsWith("data:") ||
        url.startsWith("blob:") ||
        url.startsWith("about:")
      ) {
        return route.continue();
      }
      try {
        const parsed = new URL(url);
        const host = parsed.hostname;
        // SSRF guard — OVERRIDES the allowlist below. A widget-declared origin
        // (or the loopback shortcut) must never reach host-only infrastructure:
        // cloud metadata + link-local always, loopback/private ranges in hosted
        // mode. Recorded as blocked so the observation still reflects it.
        if (isBlockedEgressHost(host, this.blockPrivateNetworks)) {
          pushBoundedDiagnostic(this.blockedRequests, url);
          return route.abort();
        }
        const isLoopback =
          host === "127.0.0.1" || host === "localhost" || host === "[::1]";
        if (
          isLoopback ||
          allowOrigins.has(parsed.origin) ||
          (this.retainsWidgets
            ? this.viewDocument.widgetEgress(route.request().frame())
            : this.widgetCspSources
          ).some((source) => cspSourceMatchesUrl(source, parsed))
        ) {
          return route.continue();
        }
      } catch {
        /* fall through to abort */
      }
      pushBoundedDiagnostic(this.blockedRequests, url);
      return route.abort();
    });

    this.page = await this.context.newPage();
    if (this.opts.observeWidgetNetwork) {
      this.widgetNetwork = new WidgetNetworkObservation();
      await this.widgetNetwork.listen(this.page);
    }
    this.page.on("console", (msg) => {
      if (msg.type() === "error")
        pushBoundedDiagnostic(this.consoleErrors, msg.text());
    });
    this.page.on("pageerror", (err) =>
      pushBoundedDiagnostic(this.consoleErrors, String(err)),
    );

    // One-tab limit: a widget must not pop a tab the model can't see. Attached
    // AFTER the main page exists so the main page's own "page" event (which
    // fires during newPage, before `this.page` is assigned) doesn't close it.
    const mainPage = this.page;
    this.context.on("page", (p) => {
      if (p !== mainPage) void p.close().catch(() => {});
    });

    // The client page acts only through its session's dispatch.
    const clientPage = this.clientPage;
    if (this.retainsWidgets && !clientPage) await this.page.exposeBinding(
      "__mcpjamAppTab",
      async (source, payload: { workspaceId?: unknown; action?: unknown; id?: unknown }) => {
        // Host chrome acts as the user, so it refuses while a model action runs.
        if (!this.isHostBindingSource(source) || this.closing || this.clientDecisionPending || this.modelInput.acting) return;
        const workspace = this.opts.getWorkspacePresentation?.().sharedWorkspace;
        const { action, id } = payload ?? {};
        if (!workspace || payload.workspaceId !== workspace.id || typeof id !== "string" ||
            (action !== "select" && action !== "close")) return;
        const transition = this.renderTail.then(async () => {
          if (this.closing || this.clientDecisionPending || !this.mounted.has(id)) return;
          if (action === "close") await this.unmount(id);
          else await this.selectMountedWidget(id);
        });
        this.renderTail = transition.catch((error) => {
          logger.debug("App tab is unavailable", { errorName: error instanceof Error ? error.name : typeof error });
        });
        await this.renderTail;
      },
    );

    if (this.opts.onWorkspaceIntent && !clientPage) {
      await this.page.exposeBinding(
        "__mcpjamSessionIntent",
        async (source, payload: { workspaceId?: unknown; intent?: RunWorkspaceIntent }) => {
          if (!this.isHostBindingSource(source) || this.closing || this.clientDecisionPending || this.modelInput.acting) return;
          const presentation = this.opts.getWorkspacePresentation?.();
          if (!presentation?.sharedWorkspace || payload?.workspaceId !== presentation.sharedWorkspace.id) return;
          const intent = payload.intent;
          const server = intent && presentation.appCatalog?.servers.find(({ serverId }) => serverId === intent.serverId);
          if (!server || !intent) return;
          if (intent.kind === "retry-discovery") {
            if (!server.failed) return;
          } else if (intent.kind === "open-app") {
            if (!this.opts.canOpenWorkspaceApps || (intent.entrypoint !== "global" && intent.entrypoint !== "thread") ||
                !server.entries.some((entry) => !entry.unopenable && entry.kind === intent.entrypoint && entry.toolName === intent.toolName)) return;
          } else {
            return;
          }
          await this.openWorkspaceIntent(intent);
        },
      );
    }

    // The page acts as the person, so it waits while the model acts.
    if (clientPage) await this.page.exposeBinding("__mcpjamSessionDispatch", (source, payload: unknown) => clientPage.dispatch(payload, {
      fromPage: this.isHostBindingSource(source) && !this.closing,
      acting: this.modelInput.acting || !!this.clientDecisionPending,
    }));

    // app->host tools/call funneled from the in-page bridge.
    await this.page.exposeBinding(
      "__mcpjamHostRpc",
      async (
        source,
        payload: {
          widgetId: string;
          name: string;
          args: Record<string, unknown>;
        },
      ) => {
        if (!this.isHostBindingSource(source)) return { error: "Host binding unavailable" };
        const widget = this.mounted.get(payload?.widgetId);
        // Fail closed: a tools/call from a widget that isn't (or is no longer)
        // mounted Node-side has no server to route to. Dispatching with an empty
        // serverId would misroute to whatever resolves "" — refuse instead.
        if (!widget || this.closing || payload.widgetId !== this.activeWidgetId) {
          return { error: "widget not mounted" };
        }
        const capabilities =
          this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES;
        if (!capabilities.serverTools) {
          return { error: "Tool calls are disabled for this host" };
        }
        // Metadata admission is in flight too; action draining must await it.
        this.pendingRpcCount += 1;
        const ended = this.appCalls.start(payload.name, payload.widgetId);
        let record: WidgetToolCall | undefined;
        try {
          const serverId = widget.serverId;
          const isCurrentView = () =>
            !this.closing &&
            payload.widgetId === this.activeWidgetId &&
            this.mounted.get(payload.widgetId) === widget;
          let visibility: Array<"model" | "app"> | undefined;
          try {
            visibility = await this.opts.resolveToolVisibility?.(serverId, payload.name);
          } catch (error) {
            logger.warn("App tool visibility lookup failed", {
              errorName: error instanceof Error ? error.name : typeof error,
            });
            return { error: "Tool declaration could not be verified" };
          }
          await this.waitForClientDecision();
          if (this.closing || payload.widgetId !== this.activeWidgetId || this.mounted.get(payload.widgetId) !== widget) {
            return { error: "widget not mounted" };
          }
          if (!(this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES).serverTools) {
            return { error: "Tool calls are disabled for this host" };
          }
          if (isWidgetToolBlocked({ ui: { visibility } }, this.opts.blockModelOnlyCalls)) {
            return { error: `Tool "${payload.name}" is not callable by apps (visibility: model-only)` };
          }
          const startedAt = Date.now();
          const completeRecording = this.workspaceRecorder.beginCall(
            payload.widgetId,
          );
          try {
            const result = await this.opts.callTool(
              serverId,
              payload.name,
              payload.args,
              isCurrentView,
              payload.widgetId,
            );
            completeRecording(true);
            record = {
              name: payload.name,
              args: payload.args,
              // An `isError` result failed, but it returned: it keeps
              // `result`, goes back to the App and reaches the model as before.
              ok: !isCallToolResultError(result),
              elapsedMs: Date.now() - startedAt,
              result,
              ...(visibility ? { visibility } : {}),
            };
            return { result };
          } catch (err) {
            completeRecording(false);
            const error = err instanceof Error ? err.message : String(err);
            record = {
              name: payload.name,
              args: payload.args,
              ok: false,
              error,
              elapsedMs: Date.now() - startedAt,
              ...(visibility ? { visibility } : {}),
            };
            return { error };
          }
        } finally {
          ended(record);
          this.pendingRpcCount -= 1;
        }
      },
    );

    await this.page.exposeBinding(
      "__mcpjamHostReadResource",
      // Failures come back as `{ error }`, never a thrown Node Error: a widget
      // can call this binding directly and would otherwise see the stack.
      async (
        source,
        payload: { widgetId: string; params: ResourceReadParams },
      ): Promise<{ result: MCPReadResourceResult } | { error: string }> => {
        if (!this.isHostBindingSource(source)) return { error: "Host binding unavailable" };
        if (typeof payload?.params?.uri !== "string")
          return { error: "Invalid resource read request" };
        const widget = this.mounted.get(payload.widgetId);
        if (!widget || this.closing)
          return { error: "Resource read owner is closed" };
        const capabilities =
          this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES;
        if (!capabilities.serverResources)
          return { error: RESOURCE_READS_DISABLED_MESSAGE };
        this.pendingRpcCount += 1;
        try {
          return {
            result: await this.opts.readResource(
              widget.serverId,
              payload.params,
            ),
          };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          // Unlike tool calls, reads leave no record in the run, and a widget
          // may swallow the rejection.
          logger.warn("MCP App resource read failed", {
            serverId: widget.serverId,
            uri: payload.params.uri,
            error,
          });
          return { error };
        } finally {
          this.pendingRpcCount -= 1;
        }
      },
    );

    await this.page.exposeBinding(
      "__mcpjamHostContext",
      async (source, payload: { widgetId: string; params: unknown }) => {
        if (!this.isHostBindingSource(source)) throw new Error("Host binding unavailable");
        if (!this.mounted.has(payload.widgetId) || this.closing)
          throw new Error("App context owner is closed");
        const capabilities =
          this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES;
        if (!capabilities.updateModelContext)
          throw new Error("App context is unavailable");
        // Eval turns keep MCPJam's default budgets.
        const params = parsePluginModelContext(
          payload.params,
          MODEL_CONTEXT_POLICY_DEFAULTS,
        );
        const previous = this.modelContexts.get(payload.widgetId);
        if ((previous?.sequence ?? 0) >= 2048)
          throw new Error("App context update limit exceeded");
        const updateId = randomUUID();
        const snapshot: PluginContextSnapshot = {
          revision: (previous?.revision ?? 0) + 1,
          sequence: (previous?.sequence ?? 0) + 1,
          state: {
            updateId,
            content: params.content ?? [],
            ...(params.structuredContent
              ? { structuredContent: params.structuredContent }
              : {}),
          },
        };
        this.modelContexts.set(payload.widgetId, snapshot);
        return {
          _meta: { "openai/modelContext": { updateId } },
          state: snapshot.state,
        };
      },
    );

    // app->host `ui/message` follow-ups funneled from the in-page bridge.
    // Buffered like tool calls and drained per action; the runner turns each
    // into a new model turn (the run-side analogue of chat's sendMessage).
    await this.page.exposeBinding(
      "__mcpjamHostFollowUp",
      async (source, payload: { widgetId: string; text: string }) => {
        if (!this.isHostBindingSource(source)) return;
        // Fail closed: ignore messages from a widget that isn't mounted.
        if (payload.widgetId !== this.activeWidgetId || !this.mounted.has(payload.widgetId) || this.closing || this.clientDecisionPending ||
            this.followUpAdmissionsAborted ||
            !(this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES).message) return;
        const text =
          typeof payload.text === "string" ? payload.text.trim() : "";
        if (text) {
          this.pendingRpcCount += 1;
          const controller = new AbortController();
          const receipt = Promise.resolve().then(async () => {
            if (controller.signal.aborted) return;
            await this.opts.onFollowUp?.(text, controller.signal);
            if (!controller.signal.aborted) this.followUpBuffer.push(text);
          });
          this.pendingFollowUpReceipts.set(receipt, controller);
          try {
            await receipt;
          } finally {
            this.pendingFollowUpReceipts.delete(receipt);
            this.pendingRpcCount -= 1;
          }
        }
      },
    );

    const basePolicy = buildSandboxProxyWidgetCsp();
    // The client page reaches each App's view tools through its proxy's relay.
    await this.viewDocument.load(this.page, this.retainsWidgets ? retainedAppHostPolicy(basePolicy) : basePolicy, [
      ...(this.opts.enableViewTools && !clientPage ? [WEBMCP_RELAY_SOURCE] : []),
      clientPage ? HARNESS_CLIENT_PAGE_BUNDLE : HARNESS_PAGE_BUNDLE,
    ]);
  }

  private withWorkspaceRecording<T extends object>(
    result: T,
  ): T & { pluginWorkspace?: PluginWorkspaceRecording } {
    const pluginWorkspace = this.workspaceRecorder.snapshot(
      this.opts.getWorkspacePresentation?.()?.hostStyle,
    );
    return pluginWorkspace ? { ...result, pluginWorkspace } : result;
  }

  /* ---- render ---- */

  renderWidget(input: RenderWidgetInput): Promise<WidgetRenderObservation> {
    if (this.opts.enableViewTools && !this.renderReceipts.has(input.toolCallId)) this.viewTools.invalidate("replaced");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const existing = this.renderReceipts.get(input.toolCallId);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        return Promise.resolve({
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          serverId: input.serverId,
          status: "mount_failed",
          elapsedMs: 0,
          ts: Date.now(),
          consoleErrors: ["Original App render binding changed"],
        });
      const replay = this.renderTail.then(async () => {
        await this.waitForClientDecision();
        const { followUps: _followUps, ...observed } = await existing.result;
        if (!this.page || !this.mounted.has(input.toolCallId)) return observed;
        await this.selectMountedWidget(input.toolCallId);
        const presentation = this.opts.getWorkspacePresentation?.();
        if (this.clientPage) await this.showClientPage();
        else if (presentation)
          await this.page.evaluate(
            (value) =>
              (
                globalThis as unknown as {
                  __mcpjamHarness: { updatePresentation(value: unknown): void };
                }
              ).__mcpjamHarness.updatePresentation(value),
            presentation,
          );
        return {
          ...this.withWorkspaceRecording(observed),
          screenshotBase64: await this.captureScreenshot(),
          ts: Date.now(),
        };
      });
      this.renderTail = replay.catch(() => {});
      return replay;
    }
    // Receipts survive close and failure: retrying a render must never replay a
    // load-time tool call or duplicate a ui/message model continuation.
    if (this.renderReceipts.size >= 256)
      return Promise.resolve({
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        serverId: input.serverId,
        status: "mount_failed",
        elapsedMs: 0,
        ts: Date.now(),
        consoleErrors: ["App render receipt limit reached"],
      });
    const render = this.renderTail.then(() => this.renderWidgetSerial(input))
      .then((result) => this.withWorkspaceRecording(result));
    this.renderReceipts.set(input.toolCallId, { fingerprint, result: render });
    this.renderTail = render.catch(() => {});
    return render;
  }

  private async renderWidgetSerial(
    input: RenderWidgetInput,
  ): Promise<WidgetRenderObservation> {
    await this.waitForClientDecision();
    const ts = Date.now();
    const started = ts;
    const base = {
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      serverId: input.serverId,
      resourceUri: input.resourceUri,
      ts,
    };

    try {
      await this.ensureLaunched();
    } catch (err) {
      if (err instanceof ChromiumNotInstalledError) {
        return {
          ...base,
          status: "browser_unavailable",
          elapsedMs: Date.now() - started,
        };
      }
      throw err;
    }
    const page = this.page!;

    if (!input.html || input.html.trim().length === 0) {
      return {
        ...base,
        status: "no_ui_resource",
        elapsedMs: Date.now() - started,
      };
    }

    const retain = this.retainsWidgets;
    if (retain && this.mounted.size >= MAX_RETAINED_WIDGETS) {
      return { ...base, status: "mount_failed", elapsedMs: Date.now() - started, consoleErrors: ["Close an App before opening another one."] };
    }
    // Capture the empty-host baseline once, before the first widget ever mounts
    // — nothing is on the page yet, so this is a clean "nothing painted" frame
    // for the paint check to diff against. Host background + viewport are
    // invariant, so the single reference serves every subsequent render.
    if (!this.blankReference) {
      this.blankReference = await page
        .screenshot({ type: "png" })
        .catch(() => null);
    }

    // Capture only this render's console errors + blocked requests (otherwise
    // an observation would attach unrelated diagnostics from earlier widgets in
    // the same iteration).
    this.consoleErrors = [];
    this.blockedRequests = [];
    this.widgetNetwork?.begin();
    // Single widget per page: the in-page renderWidget disposes any prior
    // widget, so drop stale Node mount entries too. Otherwise after two
    // keepMounted renders, executeAction(oldToolCallId) would pass the mount
    // check and drive the CURRENT page instead of the (gone) old widget.
    if (!retain) {
      for (const id of this.mounted.keys()) this.workspaceRecorder.close(id);
      this.mounted.clear();
    }
    this.workspaceRecorder.open(input.toolCallId);
    this.opts.onShowApp?.();
    this.activeWidgetId = input.toolCallId;
    this.mounted.set(input.toolCallId, {
      resourceUri: input.resourceUri,
      serverId: input.serverId,
      title: input.toolName,
      actionCount: 0,
    });
    // Arm the network route's COARSE egress backstop with this widget's
    // declared origins (union of all directives) BEFORE the in-page mount. The
    // route only decides "may a request leave the machine at all"; the injected
    // in-iframe CSP below does the directive-precise enforcement (connect vs
    // resource vs frame). Set before mount so first subresource fetches are
    // judged against the widget's own policy, not aborted into a blank paint.
    const allowedSources = [
      ...(input.cspMeta?.connect_domains ?? []),
      ...(input.cspMeta?.resource_domains ?? []),
      ...(input.cspMeta?.frame_domains ?? []),
    ]
      .map(sanitizeDomain)
      .filter(Boolean);

    // Enforce the widget's declared CSP IN the iframe with the SAME policy the
    // production sandbox proxy injects (see sandbox-proxy-csp.ts, pinned to
    // sandbox-proxy.html by a parity test). A more permissive policy would make
    // render observations false positives — a widget needing eval()/<object>/
    // base-uri or 'self' egress could "render" here yet be blocked by the real
    // sandbox. The browser then applies real directive semantics: a `fetch()`
    // only reaches a `connect_domains` origin, a script/font/img only a
    // `resource_domains` origin; an undeclared widget gets the SEP restrictive
    // default (`default-src 'none'`) instead of running open.
    const cspContent = buildSandboxProxyWidgetCsp(input.cspMeta);
    const policedHtml = injectCspMeta(input.html, cspContent, this.opts.enableViewTools ? `<script>${WEBMCP_VIEW_POLYFILL_JS}</script>` : "");
    let viewUrl: string | undefined;
    // The renderer's sandbox proxy injects the CSP and view-tool shims itself.
    const clientPage = this.clientPage?.render(input, this.viewDocument.mountProxy(input.toolCallId, input.html, cspContent, allowedSources));
    if (retain && !clientPage) {
      viewUrl = this.viewDocument.mountWidget(input.toolCallId, policedHtml, cspContent, allowedSources);
    } else if (!retain) {
      this.widgetCspSources = allowedSources;
      await this.viewDocument.load(page, cspContent, [
        ...(this.opts.enableViewTools ? [WEBMCP_RELAY_SOURCE] : []),
        HARNESS_PAGE_BUNDLE,
      ]);
    }

    // Tool calls a widget makes from its render until the next action are not
    // part of an action result, so they are not recorded.
    this.appCalls.beginRender(input.toolCallId);
    let pageResult: HarnessPageRenderResult;
    try {
      pageResult = await page.evaluate(
        (opts) =>
          (
            globalThis as unknown as { __mcpjamHarness: HarnessPageApi }
          ).__mcpjamHarness.renderWidget(opts),
        {
          widgetId: input.toolCallId,
          enableViewTools: this.opts.enableViewTools,
          html: viewUrl || clientPage ? "" : policedHtml,
          viewUrl,
          presentation: this.opts.getWorkspacePresentation?.(),
          hostCapabilities:
            this.opts.hostCapabilities ?? DEFAULT_BROWSER_HOST_CAPABILITIES,
          hostInfo: this.opts.hostInfo ?? {
            name: this.opts.getWorkspacePresentation?.()?.hostStyle === "chatgpt"
              ? "ChatGPT" : "mcpjam-eval-harness",
            version: "1.0.0",
          },
          permissions: input.permissions,
          sandboxAttrs: input.sandboxAttrs,
          allowFeatures: input.allowFeatures,
          toolInput: input.toolInput,
          toolOutput: input.toolOutput,
          renderTimeoutMs: this.budgets.renderTimeoutMs,
          ...(clientPage && { clientPage }),
        },
      );
    } catch (err) {
      await this.unmount(input.toolCallId);
      return {
        ...base,
        status: "render_error",
        consoleErrors: [...this.consoleErrors],
        elapsedMs: Date.now() - started,
      };
    }

    // Unlike its tool calls, `ui/message` follow-ups emitted during render
    // (auto-send-on-render widgets) ARE intended model-continuation turns —
    // carry them out on the observation so the runner can drain them.
    const renderFollowUps = this.followUpBuffer.splice(0);

    if (pageResult.setupFailure) {
      await this.unmount(input.toolCallId);
      throw new ClientPageSetupError(pageResult.mountError ?? "The run page couldn't show this App.");
    }
    if (!pageResult.mounted) {
      await this.unmount(input.toolCallId);
      return {
        ...base,
        status: "mount_failed",
        bridgeInitialized: pageResult.bridgeInitialized,
        consoleErrors: [
          ...this.consoleErrors,
          ...(pageResult.mountError ? [pageResult.mountError] : []),
        ],
        elapsedMs: Date.now() - started,
      };
    }
    const toolDataProblems = pageResult.toolData?.problems ?? [];

    // `pageResult.blank` is a DOM check sampled the instant the bridge
    // handshakes — but handshaking is not painting, and DOM-presence is not
    // pixels. Data-driven / canvas widgets (Excalidraw) only draw after they
    // receive tool data and fetch their code from a CDN, seconds later. Whenever
    // the bridge is live, wait for an actual painted frame (up to the paint
    // budget) BEFORE snapshotting, so the screenshot shows the rendered widget
    // and classification doesn't hinge on CDN cache warmth or DOM timing.
    let blank = pageResult.blank;
    let paintedFrame: Buffer | null = null;
    if (pageResult.bridgeInitialized) {
      await this.updateAppTabs();
      ({ blank, frame: paintedFrame } = await this.waitForWidgetPaint());
    }
    if (retain && pageResult.bridgeInitialized) {
      blank = await appDocument(page, input.toolCallId).then((app) => app.locator("body").evaluate<boolean, undefined>(
        "body => !body.innerText.trim() && ![...body.querySelectorAll('*:not(script):not(style)')].some(el => { const box = el.getBoundingClientRect(); return box.width > 1 && box.height > 1; })",
        undefined, { timeout: this.budgets.renderTimeoutMs },
      )).catch(() => true);
    }

    let screenshotBase64: string | undefined;
    try {
      // Store the exact frame the blank verdict was made on (encoding it to fit
      // the byte budget); only re-shoot when the paint wait produced no frame
      // (no bridge, or its screenshots failed).
      screenshotBase64 = paintedFrame
        ? await this.encodeScreenshot(paintedFrame)
        : await this.captureScreenshot();
    } catch {
      // A widget we can't screenshot is useless for screenshot-driven Computer
      // Use, so unmount it even when keepMounted was requested — keeping
      // getMountedWidgetId() == "a usable, rendered widget" (the single source
      // of truth the eval runner gates on). This includes the by-design
      // oversized-screenshot case: `captureScreenshot` throws rather than emit
      // an image over the byte budget, so a widget that renders but produces an
      // unencodable-within-budget frame is reported as `screenshot_failed`
      // (fail closed; at 1280×800 @ JPEG q20 effectively unreachable).
      await this.unmount(input.toolCallId);
      return {
        ...base,
        status: "screenshot_failed",
        bridgeInitialized: pageResult.bridgeInitialized,
        consoleErrors: [...toolDataProblems, ...this.consoleErrors],
        elapsedMs: Date.now() - started,
      };
    }

    let status: WidgetRenderStatus;
    if (!pageResult.bridgeInitialized) status = "bridge_timeout";
    // A widget that rejected its data, or never received it, has not rendered
    // it, however much it painted.
    else if (toolDataProblems.length) status = "render_error";
    else if (blank) status = "blank_screenshot";
    else status = "rendered";
    const consoleErrors = [...toolDataProblems, ...this.consoleErrors];

    // Only a fully-rendered widget stays mounted for Computer Use. Any other
    // outcome is torn down IN THE PAGE too (not just removed from `mounted`),
    // so a leftover iframe + host bridge can't keep running and misroute a
    // later widget-initiated tools/call (its serverId would resolve to "").
    if (!(input.keepMounted && status === "rendered")) {
      await this.unmount(input.toolCallId);
    }

    return {
      ...base,
      status,
      networkObservation: this.widgetNetwork?.finish(input.cspMeta, status === "rendered"),
      bridgeInitialized: pageResult.bridgeInitialized,
      screenshotBase64,
      consoleErrors: consoleErrors.length ? consoleErrors : undefined,
      blockedRequests: this.blockedRequests.length
        ? [...this.blockedRequests]
        : undefined,
      ...(renderFollowUps.length ? { followUps: renderFollowUps } : {}),
      elapsedMs: Date.now() - started,
    };
  }

  /**
   * Wait until the widget's frame has both PAINTED (diverged from the empty-host
   * baseline) and SETTLED (stopped changing between samples), bounded by the
   * paint budget; returns the final blank state.
   *
   * This is content-agnostic, which is the point: it works the same for a DOM
   * widget, a `<canvas>`/WebGL app (e.g. Excalidraw, which mounts its canvas
   * element — "non-blank" to the DOM — long before it draws), a progressively
   * hydrated app, or a slow CDN load, with no per-widget delay tuning. Frame
   * equality is a byte compare of PNG screenshots (Chromium encodes identical
   * pixels identically), so there's no image decoding and no native-image dep.
   *
   * - A widget that paints quickly diverges + stabilizes in a couple of samples.
   * - A genuinely-blank widget never diverges from the baseline and falls
   *   through to the budget → reported blank.
   * - A perpetually-animating widget never stabilizes → hits the budget, and we
   *   snapshot the latest (painted) frame → reported rendered.
   *
   * Returns the final blank verdict AND the frame it was decided on, so the
   * caller stores the SAME image it classified (status can't disagree with the
   * screenshot).
   */
  private async waitForWidgetPaint(): Promise<{
    blank: boolean;
    frame: Buffer | null;
  }> {
    const page = this.page;
    if (!page) return { blank: true, frame: null };
    const baseline = this.blankReference;
    const deadline = Date.now() + this.budgets.paintTimeoutMs;
    // Let code/CDN fetches finish first, so a network-driven widget is sampled
    // after its load rather than during it (avoids fixating on a pre-paint
    // intermediate state). Capped to the paint budget so this can't consume it
    // whole and starve the poll below — the poll does the actual classification
    // and MUST run at least once. Best-effort: falls through on timeout.
    await page
      .waitForLoadState("networkidle", {
        timeout: Math.min(
          this.budgets.settleTimeoutMs,
          this.budgets.paintTimeoutMs,
        ),
      })
      .catch(() => {});

    let prev: Buffer | null = null;
    let frame: Buffer | null = null;
    // do/while: always sample at least once, even if the wait above already
    // exhausted the budget — otherwise `frame` stays null and we'd fail toward
    // "rendered", mislabeling a blank widget.
    do {
      const shot = await page.screenshot({ type: "png" }).catch(() => null);
      // A failed shot is transient: keep the last good frame and retry until the
      // deadline rather than aborting (which would force a "rendered" verdict on
      // an unseen frame). `frame` stays null only if EVERY shot failed — then the
      // caller's screenshot also fails and the render is `screenshot_failed`.
      if (shot) {
        frame = shot;
        const painted = !baseline || !framesEqual(shot, baseline);
        const settled = framesEqual(shot, prev);
        if (painted && settled) break;
        prev = shot;
      }
      await page.waitForTimeout(150);
    } while (Date.now() < deadline);

    // Blank iff the settled frame is still indistinguishable from the empty
    // baseline. With no baseline (capture failed), fail toward "rendered" rather
    // than mislabel a real widget blank.
    const blank = !frame || !baseline ? false : framesEqual(frame, baseline);
    return { blank, frame };
  }

  /* ---- interact ---- */

  executeAction(input: {
    toolCallId: string;
    action: BrowserActionSpec;
  }, followUpSignal?: AbortSignal): Promise<BrowserActionResult> {
    return this.viewTools.runAction(input.toolCallId, () => this.modelInput.during(() => this.executeActionSerial(input, followUpSignal)), followUpSignal,
      this.retainsWidgets && this.mounted.has(input.toolCallId) ? () => this.selectMountedWidget(input.toolCallId) : undefined)
      .then((result) => this.withWorkspaceRecording(result));
  }

  private async executeActionSerial(input: Parameters<McpAppBrowserHarness["executeAction"]>[0], followUpSignal?: AbortSignal): Promise<BrowserActionResult> {
    const started = Date.now();
    const widget = this.mounted.get(input.toolCallId);
    if (!widget || !this.page) {
      return {
        action: input.action,
        widgetToolCalls: [],
        elapsedMs: 0,
        note: "no_rendered_widget",
      };
    }
    // The step cap is per-widget and terminal: once a widget exhausts it, the
    // contract ("…before forced dismiss") is to tear it down so a runaway widget
    // can't keep being driven and the next render starts clean. The screenshot
    // cap is per-ITERATION (shared across widgets), so don't dismiss this widget
    // for it — just refuse further actions on it.
    const stepBudgetExceeded =
      widget.actionCount >= this.budgets.maxBrowserStepsPerWidget;
    const screenshotBudgetExceeded =
      this.screenshotCount >= this.budgets.totalScreenshotsPerIteration;
    if (stepBudgetExceeded) {
      await this.unmount(input.toolCallId);
    }
    if (stepBudgetExceeded || screenshotBudgetExceeded) {
      return {
        action: input.action,
        widgetToolCalls: [],
        elapsedMs: Date.now() - started,
        note: stepBudgetExceeded
          ? "step_budget_exceeded"
          : "screenshot_budget_exceeded",
      };
    }
    // The model acts in the App it sees, even one the persona hid.
    await this.selectMountedWidget(input.toolCallId, true);
    const action = await this.modelInput.admit(this.page, input.toolCallId, input.action);
    // Refused input never reaches the page and costs the App no step.
    if (!action) {
      return { action: input.action, widgetToolCalls: [], screenshotBase64: await this.actionScreenshot(), elapsedMs: Date.now() - started, note: OUTSIDE_APP };
    }
    widget.actionCount += 1;
    this.appCalls.begin(input.toolCallId);
    this.followUpBuffer = [];

    await this.applyAction(action);
    await this.settle();

    // The app->host round-trip (postMessage -> host bridge -> exposeBinding ->
    // Node -> back) is async across the CDP boundary, so a fixed settle tail is
    // racy. Debounce-collect until the tool-call buffer is stable (bounded).
    const { records: widgetToolCalls } = await this.drainAfterAction();
    const screenshotBase64 = await this.actionScreenshot();

    const followUpQueued = followUpSignal &&
      await this.waitForFollowUpReceipts(followUpSignal, false) &&
      this.followUpBuffer.length > 0;
    return {
      action: input.action,
      screenshotBase64,
      widgetToolCalls,
      elapsedMs: Date.now() - started,
      ...(followUpQueued ? { appFollowUpQueued: true } : {}),
    };
  }

  /* ---- scripted interaction steps (Widget interaction checks) ---- */

  /** The workspace controls live in the trusted host document. */
  async visibleHostAppControl(): Promise<string | undefined> {
    if (!this.page || !this.getMountedWidgetId()) return;
    const workspace = this.page.locator("#mcpjam-widget-root");
    for (const name of ["Back to chat", "Show app"]) {
      const control = workspace.getByRole("button", { name, exact: true });
      if ((await control.count()) === 1 && (await control.isVisible())) return name;
    }
  }

  /**
   * Replay one scripted step against the mounted widget. Action steps
   * (click/type/key/scroll/wait) drive the widget; an `assert` step checks it
   * and sets `ok=false` with a `reason` on failure. The caller accumulates
   * `widgetToolCalls` across the run and passes them as `priorWidgetToolCalls`
   * so a `widgetToolCalled` assertion can see a call an earlier step triggered.
   */
  runScriptedStep(input: {
    toolCallId: string;
    step: ScriptedStep;
    priorWidgetToolCalls?: WidgetToolCall[];
    /** How long the step's locator may wait; an Interact step's app wait sets it. */
    timeoutMs?: number;
    /** Ends the wait for the app's tool calls early, as an agent step's deadline does; calls still running are reported. */
    signal?: AbortSignal;
    /** A widget check's step, which runs while its App's render, and maybe its launch, is still open. */
    widgetCheck?: boolean;
  }): Promise<ScriptedStepResult> {
    // A host step on a sidebar or side panel entry needs no mounted App, and
    // stays out of the view queue, which the App it opens replaces.
    const entry = workspaceEntryFor(this.workspaceEntries(), input.step);
    if (entry && input.widgetCheck) {
      // Opening it would queue behind the launch that is running this check.
      return Promise.resolve({ step: input.step, ok: false, reason: WIDGET_CHECK_OPENS_NO_APP, widgetToolCalls: [], followUps: [], elapsedMs: 0 });
    }
    if (entry) {
      return openWorkspaceEntry(input.step, entry, {
        screenshotsLeft: () => this.screenshotCount < this.budgets.totalScreenshotsPerIteration,
        open: (intent) => intent.kind === "sign-in" ? this.actOnClientPage(intent) : this.openWorkspaceIntent(intent),
        screenshot: () => this.actionScreenshot(),
      }).then((result) => this.withWorkspaceRecording(result));
    }
    return this.viewTools.runAction(input.toolCallId, () => this.runScriptedStepSerial(input), undefined,
      this.retainsWidgets && this.mounted.has(input.toolCallId) ? () => this.selectMountedWidget(input.toolCallId) : undefined)
      .then((result) => this.withWorkspaceRecording(result));
  }

  private async runScriptedStepSerial(input: Parameters<McpAppBrowserHarness["runScriptedStep"]>[0]): Promise<ScriptedStepResult> {
    const started = Date.now();
    const { step } = input;
    const widget = this.mounted.get(input.toolCallId);
    if (!widget || !this.page) {
      return {
        step,
        ok: false,
        reason: "no rendered widget",
        widgetToolCalls: [],
        followUps: [],
        elapsedMs: 0,
        note: "no_rendered_widget",
      };
    }
    // The SAME per-widget budget `executeAction` enforces, and for the same
    // reason: a scripted step drives the page and captures a frame, so a
    // caller that only ever posts semantic steps would otherwise drive a
    // runaway widget forever — refreshing the session TTL on every call —
    // while the coordinate path next door is capped at twelve. This became
    // reachable when the step path was exposed as its own route; before that
    // only the eval runner drove it, with its own bounded step list.
    const stepBudgetExceeded =
      widget.actionCount >= this.budgets.maxBrowserStepsPerWidget;
    // The screenshot budget is per-ITERATION and shared across widgets, so a
    // scripted step can exhaust it even on a widget with steps to spare —
    // every successful step captures a frame. Checked with the same split
    // `executeAction` uses: the step cap DISMISSES the widget (terminal, per
    // its contract), the screenshot cap only refuses further steps on it.
    const screenshotBudgetExceeded =
      this.screenshotCount >= this.budgets.totalScreenshotsPerIteration;
    if (stepBudgetExceeded) {
      await this.unmount(input.toolCallId);
    }
    if (stepBudgetExceeded || screenshotBudgetExceeded) {
      return {
        step,
        ok: false,
        reason: stepBudgetExceeded
          ? "per-widget step budget exhausted"
          : "per-iteration screenshot budget exhausted",
        widgetToolCalls: [],
        followUps: [],
        elapsedMs: Date.now() - started,
        note: stepBudgetExceeded
          ? "step_budget_exceeded"
          : "screenshot_budget_exceeded",
      };
    }
    widget.actionCount += 1;
    this.appCalls.begin(input.toolCallId);
    this.followUpBuffer = [];

    let ok = true;
    let reason: string | undefined;
    const timeout = input.timeoutMs ?? SCRIPTED_STEP_TIMEOUT_MS;
    try {
      switch (step.kind) {
        case "click": {
          // A recording made on today's page keeps its App panel targets on the client page.
          const recorded = this.clientPage && recordedAppPanelControl(step);
          if (recorded) {
            if (recorded === "Show app") await this.selectMountedWidget(input.toolCallId, true);
            break;
          }
          if (step.target.scope === "host") {
            const name = await this.visibleHostAppControl();
            if (
              !name || step.target.role?.role !== "button" ||
              step.target.role.name !== name || !step.target.role.exact ||
              step.target.css || step.target.text || step.target.testId ||
              step.target.nth !== undefined || step.clickType && step.clickType !== "left"
            ) throw new Error("The selected host control is unavailable.");
          }
          const loc = await scriptedTarget(this.page, input.toolCallId, step.target);
          if (step.clickType === "double") await loc.dblclick({ timeout });
          else if (step.clickType === "right")
            await loc.click({ button: "right", timeout });
          else await loc.click({ timeout });
          break;
        }
        case "type": {
          if (step.target.scope === "host") throw new Error("Host controls do not accept text input.");
          const loc = await scriptedTarget(this.page, input.toolCallId, step.target);
          await loc.fill(step.text, { timeout });
          break;
        }
        case "key":
          await this.page.keyboard.press(step.key);
          break;
        case "scroll": {
          const amount = (step.amount ?? 3) * 100;
          await this.page.mouse.wheel(
            0,
            step.direction === "up" ? -amount : amount,
          );
          break;
        }
        case "wait":
          await this.page.waitForTimeout(step.ms);
          break;
        case "assert": {
          const verdict = await this.evaluateAssertion(
            input.toolCallId,
            step.assertion,
            input.priorWidgetToolCalls ?? [],
            timeout,
          );
          ok = verdict.ok;
          reason = verdict.reason;
          break;
        }
      }
    } catch (err) {
      ok = false;
      reason = err instanceof Error ? err.message : String(err);
    }

    const actedAt = Date.now();
    await this.settle();
    const { records: stepCalls, earlier, running } = await this.drainAfterAction(input.signal);
    const appCallWaitMs = Date.now() - actedAt;
    // The session drain waits for the in-page forwarding promise before it
    // consumes this step's admitted follow-ups.
    const followUps = this.followUpBuffer.splice(0);
    const screenshotBase64 = await this.actionScreenshot();

    return {
      step,
      ok,
      ...(reason ? { reason } : {}),
      screenshotBase64,
      widgetToolCalls: stepCalls,
      followUps,
      elapsedMs: Date.now() - started,
      appCallWaitMs,
      ...(running.length ? { appCallsRunning: running } : {}),
      ...(earlier ? { earlierAppCalls: earlier } : {}),
    };
  }

  private async evaluateAssertion(
    toolCallId: string,
    assertion: StepAssertion,
    priorWidgetToolCalls: WidgetToolCall[],
    timeout: number,
  ): Promise<{ ok: boolean; reason?: string }> {
    switch (assertion.type) {
      case "textVisible": {
        const loc = (await appDocument(this.page!, toolCallId)).getByText(assertion.text).first();
        const ok = await loc
          .waitFor({ state: "visible", timeout })
          .then(() => true)
          .catch(() => false);
        return ok
          ? { ok: true }
          : { ok: false, reason: `text not visible: "${assertion.text}"` };
      }
      case "elementVisible": {
        const loc = (await scriptedTarget(this.page!, toolCallId, assertion.target)).first();
        const ok = await loc
          .waitFor({ state: "visible", timeout })
          .then(() => true)
          .catch(() => false);
        return ok ? { ok: true } : { ok: false, reason: "element not visible" };
      }
      case "elementHidden": {
        const loc = (await scriptedTarget(this.page!, toolCallId, assertion.target)).first();
        const ok = await loc
          .waitFor({ state: "hidden", timeout })
          .then(() => true)
          .catch(() => false);
        return ok
          ? { ok: true }
          : { ok: false, reason: "element is visible (expected hidden)" };
      }
      case "inputValue": {
        const loc = (await scriptedTarget(this.page!, toolCallId, assertion.target)).first();
        try {
          const actual = await loc.inputValue({ timeout });
          return actual === assertion.equals
            ? { ok: true }
            : {
                ok: false,
                reason: `input value "${actual}" ≠ "${assertion.equals}"`,
              };
        } catch (err) {
          return {
            ok: false,
            reason: err instanceof Error ? err.message : String(err),
          };
        }
      }
      case "widgetToolCalled": {
        const called = priorWidgetToolCalls.some(
          (c) => c.name === assertion.toolName,
        );
        return called
          ? { ok: true }
          : {
              ok: false,
              reason: `widget did not call tool "${assertion.toolName}"`,
            };
      }
    }
  }

  private async applyAction(action: BrowserActionSpec): Promise<void> {
    const page = this.page!;
    const [x, y] = action.coordinate ?? [0, 0];
    switch (action.action) {
      case "left_click":
        await page.mouse.click(x, y);
        break;
      case "double_click":
        await page.mouse.dblclick(x, y);
        break;
      case "right_click":
        await page.mouse.click(x, y, { button: "right" });
        break;
      case "mouse_move":
        await page.mouse.move(x, y);
        break;
      case "type":
        if (action.text) await page.keyboard.type(action.text);
        break;
      case "key":
        if (action.text) await page.keyboard.press(action.text);
        break;
      case "scroll": {
        const amount = (action.scrollAmount ?? 3) * 100;
        const dir = action.scrollDirection ?? "down";
        const dx = dir === "right" ? amount : dir === "left" ? -amount : 0;
        const dy = dir === "down" ? amount : dir === "up" ? -amount : 0;
        if (action.coordinate) await page.mouse.move(x, y);
        await page.mouse.wheel(dx, dy);
        break;
      }
      case "wait":
        await page.waitForTimeout(
          Math.min(action.duration ?? 250, this.budgets.settleTimeoutMs),
        );
        break;
      case "screenshot":
        break;
    }
  }

  private async settle(): Promise<void> {
    const page = this.page!;
    await page
      .waitForLoadState("networkidle", {
        timeout: this.budgets.settleTimeoutMs,
      })
      .catch(() => {});
    await page.waitForTimeout(50);
  }

  /** Collect the widget tool calls that ended since the action began. Waits,
   *  up to settleTimeoutMs, until no RPC is in flight and no record arrived
   *  for one interval; and, until appCallTimeoutMs after the action began, for
   *  every call the action made, so a slow call stays with its action. */
  private async drainAfterAction(signal?: AbortSignal): Promise<CollectedAppCalls<WidgetToolCall> & { running: RunningAppCall[] }> {
    const page = this.page!;
    const started = Date.now();
    let prev = -1;
    const { settleTimeoutMs, appCallTimeoutMs } = this.budgets;
    for (;;) {
      const n = this.appCalls.endedCount;
      const ownRunning = this.appCalls.runningNow().length > 0;
      const elapsed = Date.now() - started;
      // One interval with no new record after the last call ends, so a call
      // the app makes on that call's result is caught too.
      if (!ownRunning && n === prev && (this.pendingRpcCount === 0 || elapsed >= settleTimeoutMs)) break;
      const outOfTime = elapsed >= settleTimeoutMs && (!ownRunning || this.appCalls.actionElapsedMs() >= appCallTimeoutMs);
      if (signal?.aborted || outOfTime) break;
      prev = n;
      await page.waitForTimeout(60);
    }
    return { ...this.appCalls.collect(), running: this.appCalls.runningNow() };
  }

  private async captureScreenshot(): Promise<string> {
    const png = await this.page!.screenshot({ type: "png" });
    return this.encodeScreenshot(png);
  }

  /** The frame after an action or step; one that can't be captured leaves the result without it. */
  private async actionScreenshot(): Promise<string | undefined> {
    try {
      return await this.captureScreenshot();
    } catch (error) {
      logger.debug("Action screenshot unavailable", { errorName: error instanceof Error ? error.name : typeof error });
      return undefined;
    }
  }

  /**
   * Encode an already-captured PNG frame to a base64 image within the byte
   * budget, re-shooting as progressively lower-quality JPEG only if the PNG is
   * over budget (there's no in-process re-encoder — sharp is intentionally not a
   * dependency — and the page still shows the same settled frame). Throws if it
   * can't fit even at the lowest quality, which callers treat as
   * `screenshot_failed`. Reused by `renderWidget` to store the very frame it
   * classified, and by `captureScreenshot` for action screenshots.
   */
  private async encodeScreenshot(png: Buffer): Promise<string> {
    // Count only successful captures so a transient screenshot failure (caller
    // catches -> screenshot_failed) doesn't burn the per-iteration budget.
    this.screenshotCount += 1;
    if (png.byteLength <= this.budgets.screenshotMaxBytes) {
      return png.toString("base64");
    }
    // Re-encode as progressively lower-quality JPEG to fit the byte budget.
    for (const quality of [70, 50, 35, 20]) {
      const jpeg = await this.page!.screenshot({ type: "jpeg", quality });
      if (jpeg.byteLength <= this.budgets.screenshotMaxBytes) {
        return jpeg.toString("base64");
      }
    }
    // Still over the byte budget even at the lowest quality: fail closed rather
    // than hand back an oversized image (callers treat a screenshot throw as
    // `screenshot_failed` on render, or leave the action screenshot unset).
    const jpeg = await this.page!.screenshot({ type: "jpeg", quality: 20 });
    throw new Error(
      `screenshot exceeds byte budget after re-encoding ` +
        `(${jpeg.byteLength} > ${this.budgets.screenshotMaxBytes} bytes)`,
    );
  }

  /**
   * Capture a TEXT view of the mounted widget: its accessibility tree plus
   * the interactive elements a scripted step can target.
   *
   * Read-only and cheap — it does not count against `maxBrowserStepsPerWidget`,
   * because looking is not acting and a caller forced to spend its interaction
   * budget on looking would interact blind to save steps.
   *
   * Failure returns a snapshot with a `note`, never a throw. A snapshot is
   * diagnostic; making it able to fail an interaction session would let the
   * observability break the thing it observes.
   */
  async captureSnapshot(toolCallId?: string): Promise<WidgetSnapshot> {
    const capturedAt = Date.now();
    const appId = toolCallId ?? this.activeWidgetId;
    if (appId === null || !this.mounted.has(appId) || !this.page) {
      return {
        mode: "a11y",
        tree: "",
        elements: [],
        capturedAt,
        note: "no_rendered_widget",
      };
    }
    if (toolCallId) await this.selectMountedWidget(toolCallId);
    let frame: FrameLocator;
    let tree = "";
    let truncated = false;
    try {
      frame = await appDocument(this.page, appId);
      tree = await frame
        .locator("body")
        .ariaSnapshot({ timeout: SCRIPTED_STEP_TIMEOUT_MS });
    } catch (error) {
      return {
        mode: "a11y",
        tree: "",
        elements: [],
        capturedAt,
        note: `snapshot_failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    if (tree.length > SNAPSHOT_MAX_CHARS) {
      // Clipped VISIBLY and flagged. A silently shortened tree would read as a
      // complete description of a smaller widget, and the caller would conclude
      // the control it wanted does not exist.
      tree = `${tree.slice(0, SNAPSHOT_MAX_CHARS)}\n… [truncated]`;
      truncated = true;
    }

    // ELEMENTS ARE DERIVED FROM THE TREE, not from DOM attributes.
    //
    // The first cut read `aria-label` and fell back to `innerText`, which is
    // wrong for most real forms: a control named through `<label for>`,
    // `aria-labelledby`, an `alt`, or a `title` has no `aria-label` and often
    // no text of its own, so it came back role-only and ambiguous — while the
    // tree printed directly above it showed the name perfectly well. The
    // snapshot contradicted itself, and the read-a-control-and-post-it-back
    // workflow this exists for broke on exactly the widgets people build.
    //
    // Playwright's ARIA snapshot already carries the COMPUTED accessible name,
    // which is the same string `getByRole(role, { name })` matches on. Parsing
    // it means the elements can only ever agree with the tree beside them.
    const elements = parseSnapshotElements(tree);
    // Test ids are not in the tree, so they are looked up only for the
    // elements already selected — bounded work, and purely additive: a target
    // is usable without one.
    for (const element of elements) {
      if (!element.role?.name) continue;
      try {
        const matches = frame.getByRole(
          element.role.role as Parameters<FrameLocator["getByRole"]>[0],
          { name: element.role.name, exact: true },
        );
        // THIS occurrence, not `.first()`. Reading the first match for every
        // sibling of an ambiguous pair labelled them all with the first one's
        // test id — actively misleading precisely when the caller is reaching
        // for a test id to tell them apart.
        const testId = await matches
          .nth(element.nth ?? 0)
          .getAttribute("data-testid", {
            timeout: SNAPSHOT_ATTRIBUTE_TIMEOUT_MS,
          });
        if (testId) element.testId = testId;
      } catch {
        // A detached element simply has no test id listed. It is still
        // addressable by role, name and nth.
      }
    }

    return {
      mode: "a11y",
      tree,
      elements,
      ...(truncated ? { truncated: true as const } : {}),
      capturedAt,
    };
  }

  /**
   * A byte-capped JPEG frame for the LIVE view — "watch it click", not the
   * durable record.
   *
   * Separate from {@link encodeScreenshot} because the two want opposite things:
   * the persisted artifact wants the best image that fits a generous budget (and
   * FAILS if none does), while a live frame wants something small enough to push
   * on every click and is happy to give up. So this only ever shoots JPEG, walks
   * quality down, and returns `null` rather than throwing — a viewer that misses
   * one frame just keeps showing the previous one.
   *
   * Deliberately does NOT count against `totalScreenshotsPerIteration`: that
   * circuit breaker exists to bound the durable artifact set, and a live view
   * that silently stopped once it tripped would be worse than no live view. The
   * action count is already bounded per widget by `maxBrowserStepsPerWidget`.
   */
  async captureLiveThumbnail(maxBytes: number): Promise<string | null> {
    if (!this.page) return null;
    try {
      for (const quality of [45, 30, 15]) {
        const jpeg = await this.page.screenshot({ type: "jpeg", quality });
        if (jpeg.byteLength <= maxBytes) return jpeg.toString("base64");
      }
    } catch {
      // Page navigating, context closing, widget torn down mid-action — a live
      // frame is never worth surfacing an error for.
    }
    return null;
  }

  /* ---- teardown ---- */

  async dismissWidget(toolCallId: string): Promise<void> {
    await this.unmount(toolCallId);
  }

  /** Tear the widget down IN THE PAGE (close its host bridge + remove its
   *  iframe) and drop the Node-side mount entry. Best-effort. */
  private async unmount(toolCallId: string): Promise<void> {
    if (this.opts.enableViewTools && this.activeWidgetId === toolCallId) this.viewTools.invalidate();
    if (this.page) {
      await this.page
        .evaluate(
          (id) =>
            (
              globalThis as unknown as { __mcpjamHarness: HarnessPageApi }
            ).__mcpjamHarness.dismissWidget(id),
          toolCallId,
        )
        .catch(() => {});
    }
    this.workspaceRecorder.close(toolCallId);
    this.mounted.delete(toolCallId);
    this.appCalls.forget(toolCallId);
    this.modelContexts.delete(toolCallId);
    this.viewDocument.closeWidget(toolCallId);
    if (this.activeWidgetId === toolCallId) {
      this.activeWidgetId = null;
      const previous = [...this.mounted.keys()].at(-1);
      if (previous && !this.closing) {
        await this.selectMountedWidget(previous);
        return;
      }
    }
    if (!this.closing) await this.updateAppTabs();
    // Only drop network allowances once NO widget remains mounted. Clearing
    // them whenever unmount runs — even for a stale tool-call id that was never
    // (or is no longer) the live mount — would strip the CURRENT widget's
    // declared origins out from under it, so its in-flight/subsequent
    // subresource fetches abort at the route gate (net::ERR_FAILED) until
    // teardown. Fail closed only when the page truly has no live widget.
    if (this.mounted.size === 0) {
      this.widgetCspSources = [];
    }
  }

  /**
   * Terminal-artifact hook: finalize and read the iteration's replay `.webm`.
   *
   * Playwright only flushes the video to disk when the context closes, so this
   * closes the context (which `dispose()` then treats as a no-op), reads the
   * file, and returns the bytes. Idempotent + fail-soft by contract — returns
   * `null` (never throws) when: the harness never launched, recording was off,
   * the context is already closed, or the file can't be read; and the result is
   * memoized so a second call (or a later `dispose()`) is a safe no-op.
   */
  collectVideo(): Promise<Buffer | null> {
    this.closing = true;
    this.videoPromise ??= this.collectVideoOnce();
    return this.videoPromise;
  }

  private async collectVideoOnce(): Promise<Buffer | null> {
    // Playwright's exposeBinding creates a page-owned disposable after its
    // await. Closing the page during that await can crash the in-process
    // protocol dispatcher, outside the caller's try/catch.
    await this.launchPromise?.catch(() => {});
    if (this.videoCollected) return this.videoBytes;
    this.videoCollected = true;

    const video = this.page?.video?.() ?? null;
    if (!video) {
      this.videoBytes = null;
      return null;
    }
    let videoPath: string | null = null;
    try {
      videoPath = await video.path();
    } catch {
      videoPath = null;
    }
    // Closing the context is what flushes the .webm. Safe if already closed.
    await waitForClose(this.context?.close());
    this.context = null;
    if (!videoPath) {
      this.videoBytes = null;
      return null;
    }
    try {
      this.videoBytes = await readFile(videoPath);
    } catch {
      this.videoBytes = null;
    }
    return this.videoBytes;
  }

  dispose(): Promise<void> {
    this.viewTools.invalidate();
    this.closing = true;
    this.disposePromise ??= this.disposeOnce();
    return this.disposePromise;
  }

  private async disposeOnce(): Promise<void> {
    await this.launchPromise?.catch(() => {});
    await this.videoPromise;
    await waitForClose(this.context?.close());
    await waitForClose(this.browser?.close());
    // Always-runs cleanup of the recording temp dir (collectVideo already read
    // the bytes into memory; the file on disk is no longer needed).
    if (this.videoDir) {
      try {
        await rm(this.videoDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      this.videoDir = null;
    }
    this.context = null;
    this.browser = null;
    this.page = null;
    // Disposal is terminal; queued renders cannot resurrect the browser.
    this.blankReference = null;
    this.mounted.clear();
    this.activeWidgetId = null;
    this.widgetCspSources = [];
  }
}

/** host-page.ts's `HostPageRenderResult`, restated so Node never imports the
 *  page module (it pulls in client code). */
interface HarnessPageRenderResult {
  mounted: boolean;
  bridgeInitialized: boolean;
  blank: boolean;
  mountError?: string;
  toolData?: ToolDataDelivery;
  setupFailure?: true;
}

// Shape of the in-page harness API (defined in host-page.ts, installed on the
// page's global after the bundle is injected). Referenced via a `globalThis`
// cast inside `page.evaluate` callbacks — those run in the browser, where
// `globalThis === window`, but are typechecked here in the Node context.
interface HarnessPageApi {
  setAppTabs: (tabs: readonly RunAppTab[], activeId: string | null) => void;
  renderWidget: (opts: unknown) => Promise<HarnessPageRenderResult>;
  dismissWidget: (widgetId: string) => boolean;
  selectWidget: (widgetId: string) => boolean;
  waitForPendingFollowUps: () => Promise<void>;
  updatePresentation: (value: HarnessPresentation, controlsOnly?: boolean) => void;
}
