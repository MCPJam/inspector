// The `WidgetHost` dependency-inversion contract — OWNED by the package.
//
// The package defines the React context + hook seam (`./widget-host-context`)
// over this contract; the inspector supplies the concrete host through
// `<WidgetHostProvider>` using its `use-widget-host.ts` adapter. The interactive
// renderer reads the host via `useWidgetHost()` once it relocates here (3d-ii).
//
// These types are STRUCTURAL replicas of the inspector shapes (the profile/store
// systems stay in the inspector by design, so the package can't import them).
import type {
  BrowserStoragePolicy,
  DisplayBehavior,
  ToolResultPolicy,
  PrepareSandboxViewRequest,
  PreparedSandboxView,
  ReleaseSandboxViewRequest,
} from "@mcpjam/sdk/widget-runtime";
// Drift-safety is enforced by the inspector's `use-widget-host.ts` adapter:
// it builds the host from the real stores/resolvers and returns it typed as this
// contract, so any source-shape drift fails typecheck there.
//
// Fold-in status: 3c seeded `surface`. 3d-i-a adds `surface` (completed),
// `debug`, and `components`. 3d-i-b folds in `environment`, `resolvers`, and
// `services` (the fn-heavy + profile-derived slices).

import type { ComponentType, ReactNode } from "react";
import type {
  AppBridge,
  McpUiHostCapabilities,
  McpUiHostContext,
  McpUiResourceCsp,
  McpUiResourcePermissions,
  McpUiStyles,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type {
  MCPPrompt,
  MCPResourceTemplate,
  SandboxCspPolicy,
  SandboxPermissionsPolicy,
} from "@mcpjam/sdk/browser";

// --- Primitives --------------------------------------------------------------

/** Sandbox CSP-mode selection. Mirrors the inspector ui-playground-store. */
export type CspMode = "permissive" | "widget-declared";

/** Widget display-mode union (SEP HostDisplayMode). */
export type DisplayMode = "inline" | "pip" | "fullscreen";

/** JSON-RPC protocol tag for traffic logging. */
export type UiProtocol = "mcp-apps" | "openai-apps";

/**
 * OpenAI Apps compat capability flags (the `window.openai.*` surface to inject).
 * Structural mirror of the inspector's `InjectedOpenAiCompatCapabilities`.
 */
export interface OpenAiAppsCapabilities {
  callTool?: boolean;
  sendFollowUpMessage?: boolean;
  setWidgetState?: boolean;
  requestDisplayMode?: "all" | "fullscreen-only" | "none";
  notifyIntrinsicHeight?: boolean;
  openExternal?: boolean;
  setOpenInAppUrl?: boolean;
  requestModal?: boolean;
  uploadFile?: boolean;
  selectFiles?: boolean;
  getFileDownloadUrl?: boolean;
  requestCheckout?: boolean;
  requestClose?: boolean;
}

// --- Environment data types --------------------------------------------------

/** usePreferencesStore theme mode. */
export type ThemeMode = "light" | "dark";

/** Host-style id (the inspector's `ScenarioHostStyle`). */
export type ScenarioHostStyle = string;

export interface DeviceCapabilities {
  hover: boolean;
  touch: boolean;
}

export type DeviceType = "fill" | "mobile" | "tablet" | "desktop" | "custom";

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** useHostContextStore draftHostContext. */
export type ProjectHostContextDraft = Record<string, unknown>;

// --- Resolved profile shapes -------------------------------------------------
//
// The profile system (client-config-v2 / client-styles) stays in the inspector;
// these are the structural shapes its resolvers PRODUCE, typed to what the
// renderer reads. The adapter assigns the real resolver results, which are
// assignable to these (drift caught there).

/** resolveEffectiveHostCapabilities — vendor-trait host caps (sandbox composed separately). */
export type ResolvedHostCapabilities = Omit<McpUiHostCapabilities, "sandbox">;

/** resolveHostInfo. */
export type ResolvedHostInfo = Record<string, unknown> | undefined;

/** Required form of the OpenAI Apps compat surface. */
export type ResolvedOpenAiAppsCapabilities = Required<OpenAiAppsCapabilities>;

export type McpAppsCspConnectDomains = {
  fetch?: boolean;
  xhr?: boolean;
  websocket?: boolean;
};

export type McpAppsCspResourceDomains = {
  script?: boolean;
  stylesheet?: boolean;
  image?: boolean;
  font?: boolean;
  media?: boolean;
};

export type CspSubtypePolicy = {
  cspConnectDomains?: McpAppsCspConnectDomains;
  cspResourceDomains?: McpAppsCspResourceDomains;
};

export type CspSubtype =
  | keyof McpAppsCspConnectDomains
  | keyof McpAppsCspResourceDomains;

/** resolveEffectiveCompatRuntime result. */
export type EffectiveCompatRuntime =
  | { injected: false }
  | { injected: true; capabilities: ResolvedOpenAiAppsCapabilities };

/** resolveEffectiveMcpAppsCapabilities — the resolved MCP-Apps capability matrix. */
export type ResolvedMcpAppsCapabilities = {
  availableDisplayModes: ("inline" | "fullscreen" | "pip")[];
  toolInputPartial: boolean;
  toolCancelled: boolean;
  hostContextChanged: boolean;
  resourceTeardown: boolean;
  toolInfo: boolean;
  openLinks: boolean;
  serverTools: boolean;
  serverResources: boolean;
  serverResourcesList?: boolean;
  logging: boolean;
  updateModelContext: boolean;
  message: boolean;
  sandboxPermissions: boolean;
  cspFrameDomains: boolean;
  cspBaseUriDomains: boolean;
  cspConnectDomains?: McpAppsCspConnectDomains;
  cspResourceDomains?: McpAppsCspResourceDomains;
  /**
   * Which halves of a tool result reach a widget. Optional like the CSP
   * subtype records above: absent means the host forwards everything.
   */
  toolResult?: ToolResultPolicy;
  resourcePrefersBorder: boolean;
  downloadFile: boolean;
  requestTeardown: boolean;
  /** `false` when the host omits `hostContext.safeAreaInsets` entirely. */
  safeAreaInsets?: boolean;
  widgetDisplayModeRequests: "accept" | "user-initiated-only" | "decline";
};

/**
 * getHostStyleOrDefault / DEFAULT_HOST_STYLE result — typed to the renderer's
 * AUDITED reads only: `.mcp.{resolveStyleVariables,fontCss,platform}` and
 * `.chatUi.{label,resolveChatBackground}` (+ `.id`). The real `HostStyleDefinition` has
 * more (the full profile/chat-ui graph); the adapter assigns it (assignable to
 * this minimal surface), so the package never replicates that graph.
 */
export interface ResolvedHostStyle {
  id: string;
  mcp: {
    resolveStyleVariables: (theme: "light" | "dark") => McpUiStyles;
    fontCss: string;
    platform: "web" | "desktop" | "mobile";
  };
  chatUi: {
    label?: string;
    resolveChatBackground: (theme: "light" | "dark") => string;
  };
}

// --- Surface -----------------------------------------------------------------

/**
 * Which surface the widget is mounted on. Collapses the inspector's
 * `useIsScenarioSurface` / `useWidgetSurface` signals into one descriptor.
 */
export type WidgetSurfaceKind =
  | "chat"
  | "playground"
  | "scenario"
  | "standalone";

/** Per-surface identity + routing the renderer reads ambiently. */
export interface WidgetSurfaceInfo {
  kind: WidgetSurfaceKind;
  /** usePersistentWidgetSurfaceHost — persistent resource-scoped surfaces. */
  persistentSurfaceHost: boolean;
  /** useWebManagedServers — route widget-content through /api/web. */
  webManagedServers: boolean;
  /**
   * HOSTED_MODE (the inspector's `@/lib/config` flag): the app runs against
   * the hosted backend (web-managed servers, no local file APIs). The renderer
   * + sandboxed iframe read this to pick hosted vs. local proxy/file paths and
   * to gate upload/download/resource-template features.
   */
  hostedMode: boolean;
  /** SANDBOX_ORIGIN (VITE_MCPJAM_SANDBOX_ORIGIN); "" when unset. */
  sandboxOrigin: string;
  /**
   * VIEW_MOUNT_MODE (VITE_MCPJAM_VIEW_MOUNT) — how the sandbox proxy mounts
   * the view. Absent means `"write"`, which is what gives the view a real URL.
   */
  viewMountMode?: "write" | "srcdoc";
  /**
   * VIEW_SUBDOMAINS_ENABLED (VITE_MCPJAM_VIEW_SUBDOMAINS) — serve each
   * server's views from their own origin. Requires wildcard DNS and a
   * certificate for the sandbox apex, so it is off unless a deploy has them.
   */
  viewSubdomainsEnabled?: boolean;
  /**
   * Playground CSP-mode selection (useUIPlaygroundStore.mcpAppsCspMode) — an
   * INPUT, not the effective mode. The renderer derives the effective sandbox
   * CSP mode from `kind` + this + the per-widget `minimalMode` prop (kept as an
   * input because `minimalMode` is per-instance).
   */
  playgroundCspMode: CspMode;
  /**
   * The one display mode the host presents this App in, chosen by the host
   * rather than negotiated: a plugin extension entrypoint opens `fullscreen`,
   * the way ChatGPT presents every entrypoint. A resource's or App's
   * display-mode declaration cannot select another mode here, so it never
   * refuses the App either. Absent: modes are negotiated as usual.
   */
  fixedDisplayMode?: DisplayMode;
  /**
   * How the client picks display modes while its Display modes extension is
   * on. `hints` names the resource metadata the hints come from. `start:
   * "hint-first"` is OpenAI's rules: omitted resource modes mean every host
   * mode, a preference picks the starting mode without narrowing, a resource
   * that declares both inline and fullscreen starts fullscreen, and a fixed
   * mode the initialized App says it cannot show refuses the App.
   * `"inline-then-move"` is Claude's: the App starts inline and moves once to
   * the side panel. Absent: modes are negotiated as before.
   */
  displayBehavior?: DisplayBehavior;
}

// --- Instrumentation ---------------------------------------------------------
//
// The debug sink is intentionally 1:1 with the inspector's widget-debug-store +
// traffic-log addLog. A non-inspector host can omit `debug` entirely and lose
// only the Sandbox/Network debug panels.

export interface WidgetMount {
  index: number;
  reason: string;
  at: number;
}

/** New mounts use an opaque string; numbers remain valid for saved data. */
export type CspMountId = string | number;

/** Selected client and declared domains captured with the mount recipe. */
export interface CspClientContext {
  surface?: "inline" | "modal";
  clientName: string;
  declaredCsp?: McpUiResourceCsp;
  capabilities: Pick<
    ResolvedMcpAppsCapabilities,
    | "cspConnectDomains"
    | "cspResourceDomains"
    | "cspFrameDomains"
    | "cspBaseUriDomains"
  >;
}

/** What MCPJam meant to install before the sandbox proxy serialized it. */
export interface CspApplicationIntent {
  /** Actual restrictions used to serialize this mount, not the live profile. */
  cspSubtypePolicy?: CspSubtypePolicy;
  clientContext?: CspClientContext;
  csp?: McpUiResourceCsp;
  cspDirectives?: Record<string, string[]>;
  permissive: boolean;
}

export interface CspViolation {
  directive: string;
  effectiveDirective?: string;
  blockedUri: string;
  /** Id of the exact inner iframe mount that emitted this event. */
  mountId?: CspMountId;
  /** The policy that caused this specific violation. */
  originalPolicy?: string;
  disposition?: "enforce" | "report";
  sourceFile?: string | null;
  lineNumber?: number | null;
  columnNumber?: number | null;
  timestamp: number;
  subtype?: CspSubtype;
}

export interface WidgetLifecycleEvent {
  kind:
    | "sandbox-proxy-ready"
    | "widget-content-requested"
    | "widget-content-ready"
    | "widget-content-error"
    | "widget-content-invalid-mimetype"
    | "bridge-connect-start"
    | "bridge-connect-ready"
    | "bridge-connect-error"
    | "bridge-connect-skipped"
    | "app-initialized"
    | "view-mounted"
    | "view-channel-closed";
  status: "ok" | "error" | "pending";
  message?: string;
  timestamp: number;
}

export interface WidgetSandboxApplied {
  sandboxAttrs?: string[];
  allowFeatures?: Record<string, string>;
  cspDirectives?: Record<string, string[]>;
  cspSubtypePolicy?: CspSubtypePolicy;
  permissive: boolean;
  hostPolicyApplied: boolean;
  restrictTo?: {
    connectDomains?: string[];
    resourceDomains?: string[];
    frameDomains?: string[];
    baseUriDomains?: string[];
  };
  cspMode?: "host-default" | "declared" | "relaxed";
  permissions?: {
    camera?: {};
    microphone?: {};
    geolocation?: {};
    clipboardWrite?: {};
  };
  /**
   * How the proxy mounted the view. `"url"` means it was written into a blank
   * same-origin frame and runs at the proxy's URL; the srcdoc values mean it
   * has no URL of its own (`"srcdoc"` was asked for, `"srcdoc-fallback"` was
   * forced because the frame's document was unreachable). `"opaque"` is the
   * intended srcdoc mount of a client whose app iframe is not same-origin
   * (e.g. Claude's no-`stable-origin` mode): no URL and an opaque origin, by design.
   */
  viewMode?: "url" | "srcdoc" | "srcdoc-fallback" | "opaque";
  /** Id of the currently displayed inner iframe mount. */
  mountId?: CspMountId;
  /** The view's document URL as reported by the proxy. */
  viewUrl?: string;
  /**
   * Origin of `viewUrl` — what a developer allowlists with a third party that
   * keys on the page URL. Absent on the srcdoc paths, which have no origin.
   */
  assignedOrigin?: string;
}

export interface WidgetSandboxInfo {
  mode: CspMode;
  connectDomains: string[];
  resourceDomains: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
  permissions?: {
    camera?: {};
    microphone?: {};
    geolocation?: {};
    clipboardWrite?: {};
  };
  headerString?: string;
  /** Latest proxy mount, retained for consumers that show current state. */
  activeMountId?: CspMountId;
  /** Applied policies keyed by proxy mount id so remounts cannot mix data. */
  appliedPoliciesByMount?: Record<
    string,
    {
      headerString: string;
      mode: "permissive" | "widget-declared";
      intent?: CspApplicationIntent;
    }
  >;
  violations: CspViolation[];
  widgetDeclared?: {
    connect_domains?: string[];
    resource_domains?: string[];
    connectDomains?: string[];
    resourceDomains?: string[];
    frameDomains?: string[];
    baseUriDomains?: string[];
  } | null;
  /**
   * `_meta.ui.domain` as declared by the server, or null when it declared
   * none. Compared against the origin MCPJam actually serves the view from;
   * a mismatch is informational, since each host's domain format differs and
   * a server can only declare one string.
   */
  declaredDomain?: string | null;
}

export interface WidgetGlobals {
  theme: "light" | "dark";
  displayMode: "inline" | "pip" | "fullscreen";
  maxHeight?: number;
  maxWidth?: number;
  locale?: string;
  safeArea?: {
    insets: { top: number; bottom: number; left: number; right: number };
  };
  timeZone?: string;
  deviceCapabilities?: { hover?: boolean; touch?: boolean };
  safeAreaInsets?: { top: number; bottom: number; left: number; right: number };
  userAgent?: {
    device: { type: string };
    capabilities: { hover: boolean; touch: boolean };
  };
}

export interface WidgetDebugInfo {
  toolCallId: string;
  toolName: string;
  protocol: "openai-apps" | "mcp-apps";
  widgetState: unknown;
  globals: WidgetGlobals;
  prefersBorder?: boolean;
  updatedAt: number;
  csp?: WidgetSandboxInfo;
  applied?: WidgetSandboxApplied;
  hostProfileId?: string;
  hostInfo?: { name: string; version: string } | null;
  lifecycle: WidgetLifecycleEvent[];
  mounts: WidgetMount[];
  modelContext?: {
    content?: unknown[];
    structuredContent?: Record<string, unknown>;
    updatedAt: number;
  } | null;
  widgetHtml?: string;
  injectedOpenAiCompat?: boolean;
  injectedOpenAiCompatCapabilities?: OpenAiAppsCapabilities;
}

export interface UiLogEvent {
  id: string;
  /** toolCallId */
  widgetId: string;
  serverId: string;
  serverName?: string;
  direction: "host-to-ui" | "ui-to-host";
  protocol: UiProtocol;
  method: string;
  timestamp: string;
  message: unknown;
}

/** Diagnostics sink — 1:1 with widget-debug-store + traffic-log addLog. */
export interface WidgetDebugSink {
  /** Release notifications for one surface without clearing other live views. */
  clearCspMount?: (toolCallId: string, mountId: CspMountId) => void;
  recordMount: (toolCallId: string, reason: string) => void;
  setWidgetDebugInfo: (
    toolCallId: string,
    info: Partial<Omit<WidgetDebugInfo, "toolCallId" | "updatedAt">>
  ) => void;
  setWidgetState: (toolCallId: string, state: unknown) => void;
  setWidgetGlobals: (
    toolCallId: string,
    globals: Partial<WidgetGlobals>
  ) => void;
  setWidgetCsp: (
    toolCallId: string,
    csp: Omit<WidgetSandboxInfo, "violations">
  ) => void;
  /**
   * The CSP string the proxy actually injected for the current mount. Merges
   * into the stored `csp` object; see the store's `setWidgetAppliedCsp`.
   */
  setWidgetAppliedCsp: (
    toolCallId: string,
    applied: {
      mountId: CspMountId;
      headerString: string;
      mode: "permissive" | "widget-declared";
      intent?: CspApplicationIntent;
    }
  ) => void;
  addCspViolation: (toolCallId: string, violation: CspViolation) => void;
  reportCspViolation: (
    toolCallId: string,
    serverId: string,
    violation: CspViolation
  ) => void;
  clearCspViolations: (toolCallId: string) => void;
  setWidgetModelContext: (
    toolCallId: string,
    context: {
      content?: unknown[];
      structuredContent?: Record<string, unknown>;
    } | null
  ) => void;
  setWidgetHtml: (
    toolCallId: string,
    html: string,
    injectedOpenAiCompat?: boolean,
    injectedOpenAiCompatCapabilities?: OpenAiAppsCapabilities
  ) => void;
  setSandboxApplied: (
    toolCallId: string,
    applied: WidgetSandboxApplied,
    hostProfileId?: string,
    hostInfo?: { name: string; version: string } | null
  ) => void;
  appendLifecycle: (toolCallId: string, event: WidgetLifecycleEvent) => void;
  /** useTrafficLogStore.addLog */
  addTrafficLog: (event: Omit<UiLogEvent, "id" | "timestamp">) => void;
}

// --- Chrome injection (optional) ---------------------------------------------
//
// The package owns widget lifecycle + bridge; the inspector injects the modal
// CHROME (its design-system <Dialog>) + billing/checkout via `components.Modal`,
// which receives children/state/callbacks only.

export interface WidgetModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

/**
 * Checkout chrome injection (Agentic Commerce / ACP). The package owns the
 * `requestCheckout` lifecycle but not the inspector's checkout UI; the inspector
 * injects its `CheckoutDialogV2` via `components.Checkout`. `session` is the raw
 * ACP checkout-session payload the widget supplied — opaque to the package, so
 * it is typed `unknown` and the inspector adapter narrows it to its own
 * `CheckoutSession` shape.
 */
export interface WidgetCheckoutProps {
  session: unknown;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Resolve the widget's checkout promise with the successful result. */
  onComplete: (result: unknown) => void;
  /** Reject the widget's checkout promise with a non-UI error. */
  onError: (error: string) => void;
  onCancel: () => void;
  onCallTool: (
    toolName: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
}

export interface WidgetHostComponents {
  Modal?: ComponentType<WidgetModalProps>;
  Checkout?: ComponentType<WidgetCheckoutProps>;
}

// --- Environment -------------------------------------------------------------

/**
 * Per-`serverId` resolved host environment — the deferred `resolveEnvironment`
 * target. Currently unused by the renderer (Phase 1b reads the raw `environment`
 * inputs + `resolvers` instead); kept on the contract for the eventual fold-in.
 */
export interface WidgetHostEnvironment {
  hostInfo: ResolvedHostInfo;
  hostCapabilities: ResolvedHostCapabilities;
  mcpAppsCapabilities: ResolvedMcpAppsCapabilities;
  injectOpenAiCompat: boolean;
  openAiCompatCapabilities?: ResolvedOpenAiAppsCapabilities;
  supportsWidgetRendering: boolean;
  theme: string;
  hostStyle: ResolvedHostStyle;
  baseHostContext: McpUiHostContext;
}

/**
 * Minimal structural projection of `mcpProfile.apps.sandbox` (the host-policy
 * sandbox overrides the renderer reads directly). The full `HostConfigMcpProfileV1`
 * is bound inside the inspector adapter's resolvers and never enters the public
 * surface; only these read-by-the-renderer fields are projected here. `csp` is
 * the SDK `SandboxCspPolicy` plus the inspector-only `cspDirectives` escape hatch.
 */
export interface WidgetHostProfileSandbox {
  csp?: SandboxCspPolicy & { cspDirectives?: Record<string, string[]> };
  permissions?: SandboxPermissionsPolicy;
  sandboxAttrs?: string[];
  allowFeatures?: Record<string, string>;
  /**
   * Probe-measured browser-storage availability inside the widget iframe.
   * Absent or `true` = available; `false` makes the sandbox proxy throw
   * `SecurityError` on access. This projection is minimal by design, so a
   * field missing here silently disappears before reaching the renderer.
   */
  browserStorage?: BrowserStoragePolicy;
  /**
   * Probe-measured: whether the app iframe shares the sandbox page's origin.
   * `false` makes the proxy mount the view in an opaque origin (srcdoc, no
   * `allow-same-origin`), `ui.domain` or not. Absent or `true` = same-origin.
   */
  sameOriginAppIframe?: boolean;
}

/**
 * Raw ambient ENV inputs the renderer reads (Phase 1b). The inspector's
 * use-widget-host adapter supplies these from its stores/contexts; these are
 * structural mirrors of the inspector store/context shapes.
 *
 * The active MCP profile (`HostConfigMcpProfileV1`) is NOT exposed as a typed
 * object — it is bound inside the adapter's resolvers (3d-iii). The renderer
 * instead reads `profileKey` (a reactivity hash) plus the minimal structural
 * projections it actually inspects (`profileSandbox`, `profileHostInfo`).
 */
export interface WidgetHostEnvironmentInputs {
  themeMode: ThemeMode;
  sharedHostStyle: ScenarioHostStyle;
  scenarioHostStyle: ScenarioHostStyle | null;
  scenarioHostTheme: "light" | "dark" | null;
  hostCapabilitiesOverride: Record<string, unknown> | undefined;
  /**
   * Stable hash of the active MCP profile. The profile object is bound in the
   * adapter's resolvers; the renderer keys its capability memos on this so they
   * recompute when the profile changes without the profile type leaking here.
   */
  profileKey: string;
  /** `mcpProfile.apps.sandbox` projection (host-policy sandbox overrides). */
  profileSandbox: WidgetHostProfileSandbox | undefined;
  /**
   * `mcpProfile.apps.appTools` projection: which ways of offering app-provided
   * tools the client supports. Absent, or a leaf absent, = on.
   */
  profileAppTools?: { mcpApps?: boolean; webmcp?: boolean };
  /** Local policy for widget calls to model-only tools. */
  blockModelOnlyCalls?: boolean;
  /** `mcpProfile.apps.uiInitialize.hostInfo` projection (AppBridge identity override). */
  profileHostInfo: { name?: unknown; version?: unknown } | undefined;
  draftHostContext: ProjectHostContextDraft;
  isPlaygroundActive: boolean;
  playgroundLocale: string;
  playgroundTimeZone: string;
  playgroundDisplayMode: DisplayMode;
  playgroundCapabilities: DeviceCapabilities;
  playgroundSafeAreaInsets: SafeAreaInsets;
  /**
   * The user picked a device preset or typed custom insets in the playground.
   * That simulates a phone, so the insets reach the widget even on a host
   * that never sends `safeAreaInsets`.
   */
  playgroundSafeAreaOverride: boolean;
  playgroundDeviceType: DeviceType;
}

// --- Resolvers ---------------------------------------------------------------

/**
 * Resolver / projection fns the renderer calls. The inspector's use-widget-host
 * adapter binds them to the real client-config-v2 / client-styles /
 * client-config implementations; typed structurally so the package owns no
 * inspector code. Drift is caught where the adapter assigns the real fns.
 */
// The profile-dependent resolvers no longer take a `profile` argument — the
// inspector adapter binds the active `HostConfigMcpProfileV1` into them, so the
// profile type stays out of the public surface. `profileKey` drives the
// renderer's recompute reactivity.
export interface WidgetHostResolvers {
  resolveEffectiveCompatRuntime: (args: {
    hostStyle: ScenarioHostStyle | string | null | undefined;
  }) => EffectiveCompatRuntime;
  resolveEffectiveMcpAppsCapabilities: (args: {
    hostStyle: ScenarioHostStyle | string | null | undefined;
  }) => ResolvedMcpAppsCapabilities;
  resolveEffectiveHostCapabilities: (args: {
    hostStyle: string | null | undefined;
    hostCapabilitiesOverride?: Record<string, unknown>;
  }) => ResolvedHostCapabilities;
  resolveHostInfo: () => ResolvedHostInfo;
  getHostStyleOrDefault: (id: string | null | undefined) => ResolvedHostStyle;
  DEFAULT_HOST_STYLE: ResolvedHostStyle;
  extractHostTheme: (
    hostContext?: Record<string, unknown>
  ) => "light" | "dark" | undefined;
  extractHostDisplayMode: (
    hostContext?: Record<string, unknown>
  ) => DisplayMode | undefined;
  extractHostDisplayModes: (
    hostContext?: Record<string, unknown>
  ) => DisplayMode[];
  clampDisplayModeToAvailableModes: (
    displayMode: DisplayMode | undefined,
    availableDisplayModes: DisplayMode[]
  ) => DisplayMode;
  stableStringifyJson: (value: unknown) => string;
}

// --- Services ----------------------------------------------------------------

export interface FetchWidgetContentRequest {
  serverId: string;
  resourceUri: string;
  toolInput: Record<string, unknown> | undefined;
  toolOutput: unknown;
  toolResponseMetadata?: Record<string, unknown> | null;
  initialWidgetState?: unknown;
  toolId: string;
  toolName: string;
  theme: string;
  cspMode: CspMode;
  injectOpenAiCompat: boolean;
  openAiCompatCapabilities?: ResolvedOpenAiAppsCapabilities;
  template?: string;
  viewMode?: string;
  viewParams?: Record<string, unknown>;
  forceWebEndpoint?: boolean;
}

export interface FetchWidgetContentResponse {
  sourceReceipt?: string;
  resourceDisplayHints?: import("@mcpjam/sdk/widget-runtime").ResourceDisplayHints;
  /** `_meta.ui` display hints, read under `displayBehavior.hints: "ui"`. */
  uiDisplayHints?: import("@mcpjam/sdk/widget-runtime").ResourceDisplayHints;
  /** A `_meta.ui.preferredDisplayMode` that isn't a mode, as JSON; ignored. */
  ignoredPreferredDisplayMode?: string;
  html: string;
  csp?: McpUiResourceCsp;
  permissions?: McpUiResourcePermissions;
  permissive?: boolean;
  mimeTypeWarning?: string;
  mimeTypeValid?: boolean;
  prefersBorder?: boolean;
  /**
   * `_meta.ui.domain` — the dedicated origin the server ASKED for. Advisory:
   * MCPJam derives the origin it serves the view from, and reports this only
   * so the Workbench can say whether the declaration matches.
   */
  declaredDomain?: string;
  /**
   * Subdomain label for this server's dedicated view origin
   * (`<label>.sandbox.mcpjam.com`), derived from the server's identity. Absent
   * when the server identifies nothing to derive from; the view then renders
   * on the default sandbox origin.
   */
  viewOriginLabel?: string;
  injectedOpenAiCompat?: boolean;
  injectedOpenAiCompatCapabilities?: ResolvedOpenAiAppsCapabilities;
}

// A `type` alias (not interface) on purpose: the inspector api's
// `ListResourcesResult` is a type alias, so it carries an implicit index
// signature and stays assignable to the MCP bridge handler's index-signature
// target. An interface here would break that assignability.
export type ListResourcesResult = {
  resources: Array<{
    uri: string;
    name: string;
    description?: string;
    mimeType?: string;
  }>;
  nextCursor?: string;
};

/**
 * Widget content fetch + MCP transport. The inspector binds these to
 * `fetchMcpAppsWidgetContent` + the MCP resource/prompt apis.
 * `listResourceTemplates` is HOST-OWNED — the inspector applies the
 * HOSTED_MODE / web-managed guard before calling the raw api.
 */
export interface WidgetHostServices {
  showRecoveryToast?: (message: string, retry: () => void) => () => void;
  reportRecovery?: (outcome: "attempt" | "approved" | "denied" | "timeout" | "retry" | "unavailable") => void;
  prepareSandboxView?: (request: PrepareSandboxViewRequest, signal?: AbortSignal) => Promise<PreparedSandboxView>;
  releaseSandboxView?: (request: ReleaseSandboxViewRequest) => Promise<void>;
  /** Host-admitted plugin navigation, never arbitrary external navigation. */
  openAppLink?: (url: string) => Promise<void>;
  sendMessage?: (params: unknown) => Promise<Record<string, unknown>>;
  updateModelContext?: (
    params: unknown
  ) => Promise<{ _meta?: Record<string, unknown> }>;

  fetchWidgetContent: (
    req: FetchWidgetContentRequest
  ) => Promise<FetchWidgetContentResponse>;
  // Mirrors the inspector api fn (returns `Promise<any>`); the bridge handler
  // treats the resource payload opaquely.
  readResource: (
    serverId: string,
    uri: string,
    opts?: { forceHosted?: boolean }
  ) => Promise<any>;
  /** Complete instance-bound resource callback; legacy services remain compatible. */
  readResourceV2?: import("@mcpjam/sdk/widget-runtime").HostBridgeCallbacks["onReadResourceV2"];
  /** Trusted fixed-lifetime extensions, installed before connect and released on close. */
  configureAppBridge?: (
    bridge: AppBridge,
    capabilities: ConstructorParameters<typeof AppBridge>[2]
  ) => void | (() => void);
  listResources: (
    serverId: string,
    cursor?: string,
    opts?: { forceHosted?: boolean }
  ) => Promise<ListResourcesResult>;
  listPrompts: (
    serverId: string,
    opts?: { forceHosted?: boolean }
  ) => Promise<MCPPrompt[]>;
  listResourceTemplates: (serverId: string) => Promise<MCPResourceTemplate[]>;
  /**
   * Session-authenticated `fetch` (the inspector's `authFetch`): attaches the
   * hosted bearer/session token for inspector API paths. Used by the widget
   * file-upload bridge (`openai:uploadFile`); plain static/cached fetches use
   * the global `fetch` directly.
   */
  authFetch: (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Promise<Response>;
  /**
   * Fetch a persisted artifact (cached widget HTML) by URL. Hosts that serve
   * artifacts through short-lived links bind this to a fetch that renews an
   * expired link. Optional: the renderer falls back to the global `fetch`.
   */
  fetchArtifact?: (url: string) => Promise<Response>;
  /**
   * What a cached artifact URL points at. A host whose artifact links are
   * re-minted over time (a new expiry, the same object) returns a key that
   * ignores the expiry, so a re-minted link does not reload a widget whose
   * bytes did not change. Optional: the URL itself is the key.
   */
  artifactCacheKey?: (url: string) => string;
}

// --- The seam ----------------------------------------------------------------

export interface WidgetHost {
  /**
   * Resolved per-server environment — the deferred fully-pre-resolved target.
   * OPTIONAL: the renderer reads the raw `environment` inputs + `resolvers`
   * instead. 3d-iii already removed the `HostConfigMcpProfileV1` type from the
   * public surface (the profile is bound inside the adapter's resolvers);
   * collapsing `environment` + `resolvers` entirely into this is a later step.
   */
  resolveEnvironment?: (serverId: string | undefined) => WidgetHostEnvironment;
  /** Raw ambient ENV inputs (Phase 1b); supplied by the inspector adapter. */
  environment: WidgetHostEnvironmentInputs;
  /** Bound resolver/projection fns (Phase 1b); bound by the inspector adapter. */
  resolvers: WidgetHostResolvers;
  services: WidgetHostServices;
  surface: WidgetSurfaceInfo;
  debug?: WidgetDebugSink;
  components?: WidgetHostComponents;
}
