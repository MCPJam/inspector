import { AdmissionTransport } from "./admission-transport";
import { useRef, useState, useEffect } from "react";
import { SandboxedIframe, SandboxedIframeHandle } from "./sandboxed-iframe";
import {
  AppBridge,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  type McpUiResourceCsp,
  type McpUiResourcePermissions,
} from "@modelcontextprotocol/ext-apps/app-bridge";
// Pure JSON-RPC parser + logging transport are shared, framework-free runtime
// helpers in the SDK.
import type { CallToolResult } from "@modelcontextprotocol/client";
import {
  applyToolResultPolicy,
  type BrowserStoragePolicy,
  extractMethod,
  LoggingTransport,
  type ToolResultPolicy,
} from "@mcpjam/sdk/widget-runtime";
// The `CspMode` type comes from the package's `WidgetHost` contract.
import { type CspMode, type CspSubtypePolicy } from "./widget-host";
// The package owns lifecycle + bridge; the inspector injects modal CHROME
// (its design-system <Dialog>) + the widget-content fetch via the WidgetHost.
import { useWidgetHost } from "./widget-host-context";
import { useAppToolsRegistryApi } from "./app-tools-registry";

export interface McpAppsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  template: string | null;
  params: Record<string, unknown>;
  registerBridgeHandlers: (bridge: AppBridge) => void;
  /**
   * SEP-1865 App-Provided Tools: the modal mounts its own AppBridge
   * against a fresh iframe. Because the modal overrides
   * `bridge.oninitialized` to suppress inline-only side effects, the
   * inline registration path (which lives inside that handler) is
   * skipped. The modal calls this helper directly after handshake — and
   * again on every `notifications/tools/list_changed` — so the model
   * sees the app's tools while the modal is the active surface for this
   * tool call. Inline + modal coexist in `useAppToolsRegistry` via
   * `surface`-keyed dedup; the registry's active-bridge fallback
   * restores inline when the modal unregisters on teardown.
   */
  refreshAppProvidedTools: (
    bridge: AppBridge,
    bridgeId: string,
    options?: {
      force?: boolean;
      surface?: "inline" | "modal";
      getIframeElement?: () => HTMLIFrameElement | null;
      isLive?: () => boolean;
    }
  ) => Promise<void>;
  widgetCsp: McpUiResourceCsp | undefined;
  widgetPermissions: McpUiResourcePermissions | undefined;
  widgetPermissive: boolean;
  widgetSandboxAttrs: string[] | undefined;
  widgetAllowFeatures: Record<string, string> | undefined;
  widgetCspDirectives: Record<string, string[]> | undefined;
  widgetCspSubtypePolicy: CspSubtypePolicy | undefined;
  widgetClientContext?: import("./widget-host").CspClientContext;
  /**
   * Host policy for the tool result the modal widget is born with. The
   * modal's `oncalltool` path already inherits this via the renderer's
   * `registerBridgeHandlers`; this prop covers the ONE result the modal
   * pushes itself, below.
   */
  widgetToolResult: ToolResultPolicy | undefined;
  widgetBrowserStorage: BrowserStoragePolicy | undefined;
  /**
   * The inline view's mount mode, so a modal over the same resource mounts
   * the same way (opaque for a client whose app iframe is not same-origin).
   */
  widgetMountMode?: "write" | "srcdoc" | "opaque";
  hostContextRef: React.RefObject<McpUiHostContext | null>;
  serverId: string;
  resourceUri: string;
  toolCallId: string;
  toolName: string;
  cspMode: CspMode;
  /**
   * Resolved compat-runtime flag the inline renderer already computed
   * for this host. The modal mounts its own iframe and fetches its own
   * HTML; passing the flag down (rather than re-resolving here) keeps
   * the modal and inline fetches in lockstep so the modal can't end up
   * shimmed while the inline view isn't (or vice versa).
   */
  injectOpenAiCompat: boolean;
  /**
   * Resolved MCP Apps `HostCapabilities` blob the inline renderer
   * already computed via `resolveEffectiveHostCapabilities`. Pass-down
   * mirrors {@link injectOpenAiCompat}: the modal mounts its own
   * AppBridge and we want inline + modal to advertise an identical
   * surface to the widget. Previously the modal hardcoded `{ openLinks,
   * serverTools, serverResources, logging, updateModelContext, message }`
   * — that masked Copilot's M365-published subset (which strips
   * `serverResources` / `logging`) and any user override in
   * `mcpProfile.apps.mcpAppsOverrides`. The `sandbox` slice is composed
   * separately at AppBridge construction from the widget-level CSP /
   * permissions props.
   */
  effectiveHostCapabilities: Omit<McpUiHostCapabilities, "sandbox">;
  /**
   * Resolved AppBridge `hostInfo` the inline renderer already computed
   * (`resolvers.resolveHostInfo(activeMcpProfile)` with the inspector
   * fallback). Passed down rather than re-resolved here so the modal and
   * inline bridges hand the widget an identical `hostInfo`, and so the modal
   * holds no inspector-app-state coupling (`useActiveMcpProfile` /
   * `resolveHostInfo` now live only in the renderer's `useWidgetHost()`).
   */
  hostInfo: { name: string; version: string };
  /**
   * Whether the active surface routes through web-managed (hosted) servers.
   * Sourced from the renderer's `host.surface.webManagedServers` so the modal's
   * widget-content fetch hits the same endpoint as the inline view.
   */
  webManagedServers: boolean;
  toolInputRef: React.RefObject<Record<string, unknown> | undefined>;
  toolOutputRef: React.RefObject<unknown>;
  themeModeRef: React.RefObject<string>;
  addUiLog: (log: {
    widgetId: string;
    serverId: string;
    direction: "host-to-ui" | "ui-to-host";
    protocol: string;
    method: string;
    message: unknown;
  }) => void;
  onCspViolation: (event: MessageEvent) => void;
  onCspApplied: (event: MessageEvent) => void;
}

export function McpAppsModal(props: McpAppsModalProps) {
  const [attempt, setAttempt] = useState(0);
  return <McpAppsModalAttempt key={attempt} {...props} retrying={attempt > 0} retryAdmission={() => setAttempt(n => n + 1)} />;
}

function McpAppsModalAttempt({
  retryAdmission,
  retrying,
  open,
  onOpenChange,
  title,
  template,
  params,
  registerBridgeHandlers,
  refreshAppProvidedTools,
  widgetCsp,
  widgetPermissions,
  widgetPermissive,
  widgetSandboxAttrs,
  widgetAllowFeatures,
  widgetCspDirectives,
  widgetCspSubtypePolicy,
  widgetClientContext,
  widgetToolResult,
  widgetBrowserStorage,
  widgetMountMode,
  hostContextRef,
  serverId,
  resourceUri,
  toolCallId,
  toolName,
  cspMode,
  injectOpenAiCompat,
  effectiveHostCapabilities,
  hostInfo,
  webManagedServers,
  toolInputRef,
  toolOutputRef,
  themeModeRef,
  addUiLog,
  onCspViolation,
  onCspApplied,
}: McpAppsModalProps & { retryAdmission: () => void; retrying: boolean }) {
  const host = useWidgetHost();
  const appToolsRegistry = useAppToolsRegistryApi();
  const Modal = host.components?.Modal;
  const [modalHtml, setModalHtml] = useState<string | null>(null);
  const [sourceReceipt, setSourceReceipt] = useState<string | undefined>();
  const [sandboxSource, setSandboxSource] = useState({ serverId, resourceUri, toolCallId });
  const modalSandboxRef = useRef<SandboxedIframeHandle>(null);
  const modalBridgeRef = useRef<AppBridge | null>(null);
  // SEP-1865 App-Provided Tools: per-modal-bridge identity. Distinct
  // from the renderer's inline ref so inline + modal can coexist in
  // `useAppToolsRegistry` and `surface`-keyed dedup keeps each surface's
  // tools separate. Cleared on teardown so `isLive` short-circuits any
  // in-flight `listTools` after the modal closes.
  const modalAppToolsBridgeIdRef = useRef<string | null>(null);
  const modalColorScheme =
    hostContextRef.current?.theme === "light" ||
    hostContextRef.current?.theme === "dark"
      ? hostContextRef.current.theme
      : themeModeRef.current === "light" || themeModeRef.current === "dark"
      ? themeModeRef.current
      : undefined;

  // Fetch modal HTML when modal opens
  useEffect(() => {
    if (!open) {
      // Clean up when modal closes
      modalBridgeRef.current?.close().catch(() => {});
      modalBridgeRef.current = null;
      // SEP-1865 App-Provided Tools: drop this modal's registration so
      // the next chat POST snapshot omits its aliases and the registry's
      // active-bridge fallback restores any coexisting inline surface.
      if (modalAppToolsBridgeIdRef.current) {
        appToolsRegistry
          .getState()
          .unregisterInstance(modalAppToolsBridgeIdRef.current);
        modalAppToolsBridgeIdRef.current = null;
      }
      setModalHtml(null);
      setSourceReceipt(undefined);
      return;
    }

    let active = true;
    const fetchModalHtml = async () => {
      try {
        const { html, sourceReceipt: receipt } = await host.services.fetchWidgetContent({
          serverId,
          forceWebEndpoint: webManagedServers,
          resourceUri,
          toolInput: toolInputRef.current,
          toolOutput: toolOutputRef.current,
          toolId: toolCallId,
          toolName,
          theme: themeModeRef.current,
          cspMode,
          injectOpenAiCompat,
          template: template ?? undefined,
          viewMode: "modal",
          viewParams: params,
        });
        if (!active) return;
        setModalHtml(html);
        setSourceReceipt(receipt);
        setSandboxSource({ serverId, resourceUri, toolCallId });
      } catch (err) {
        console.error("[MCP Apps] Failed to fetch modal HTML", err);
      }
    };

    fetchModalHtml();
    return () => { active = false; };
  }, [
    appToolsRegistry,
    open,
    template,
    params,
    serverId,
    resourceUri,
    toolCallId,
    toolName,
    cspMode,
    injectOpenAiCompat,
    webManagedServers,
    toolInputRef,
    toolOutputRef,
    themeModeRef,
  ]);

  // Initialize modal bridge when modal HTML is ready
  useEffect(() => {
    if (!modalHtml || !open) return;
    const iframe = modalSandboxRef.current?.getIframeElement();
    if (!iframe?.contentWindow) return;

    // Vendor-trait HostCapabilities come from the inline renderer's
    // resolver (matrix-derived + user override). Sandbox is composed
    // here from the widget-level resource CSP / permissions per
    // SEP-1865 (sandbox is per-resource, not a vendor trait — see
    // HostMcpProfile.mcpAppsCapabilities doc). `hostInfo` is the same
    // resolved blob the inline renderer hands its bridge (ChatGPT-like
    // templates may override it via mcpProfile.apps.uiInitialize.hostInfo);
    // passing it down keeps inline + modal in lockstep.
    const bridge = new AppBridge(
      null,
      hostInfo,
      {
        ...effectiveHostCapabilities,
        sandbox: {
          csp: widgetPermissive ? undefined : widgetCsp,
          permissions: widgetPermissions,
        },
      },
      { hostContext: hostContextRef.current ?? {} }
    );

    // Reuse the same handlers as the inline bridge
    registerBridgeHandlers(bridge);

    // Override onsizechange to target modal iframe instead of main widget
    bridge.onsizechange = ({ width, height }) => {
      const modalIframe = modalSandboxRef.current?.getIframeElement();
      if (!modalIframe) return;

      if (height !== undefined) {
        const style = getComputedStyle(modalIframe);
        const isBorderBox = style.boxSizing === "border-box";

        let adjustedHeight = height;
        if (isBorderBox) {
          adjustedHeight +=
            parseFloat(style.borderTopWidth) +
            parseFloat(style.borderBottomWidth);
        }

        modalIframe.style.height = `${adjustedHeight}px`;
      }

      if (width !== undefined) {
        modalIframe.style.width = `${width}px`;
      }
    };

    // Override oninitialized so it doesn't set the main isReady state.
    // SEP-1865 App-Provided Tools: this replaces (not wraps) the
    // inline handler set by `registerBridgeHandlers`, so we have to
    // re-run the parts of that handler that matter for the modal
    // bridge — currently the app-tools registration. Inline state
    // mutations (setIsReady, setReinitCount, display-mode publish,
    // etc.) intentionally stay skipped: the modal has its own
    // lifecycle and must not steer the inline renderer's React state.
    bridge.oninitialized = () => {
      // Send tool input/output to the modal bridge after initialization
      const resolvedToolInput = toolInputRef.current ?? {};
      bridge.sendToolInput({ arguments: resolvedToolInput });
      if (toolOutputRef.current) {
        // ext-apps (v1-sdk peer) and the v2 client each declare a structurally
        // identical but nominally distinct CallToolResult; cast to exactly what
        // the bridge accepts at this Apps-compat seam (§1D).
        bridge.sendToolResult(
          applyToolResultPolicy(
            toolOutputRef.current as Partial<CallToolResult>,
            widgetToolResult
          ) as Parameters<typeof bridge.sendToolResult>[0]
        );
      }

      {
        const bridgeId =
          modalAppToolsBridgeIdRef.current ?? crypto.randomUUID();
        modalAppToolsBridgeIdRef.current = bridgeId;
        void refreshAppProvidedTools(bridge, bridgeId, {
          surface: "modal",
          getIframeElement: () =>
            modalSandboxRef.current?.getIframeElement() ?? null,
          isLive: () => modalAppToolsBridgeIdRef.current === bridgeId,
        });
      }
    };

    modalBridgeRef.current = bridge;
    const pendingRpcMethods = new Map<string | number, string>();

    const transport = new LoggingTransport(
      new AdmissionTransport(() => !modalSandboxRef.current || Boolean(modalSandboxRef.current?.blocked?.()), iframe.contentWindow),
      {
        onSend: (message) => {
          const request = message as { id?: string | number; method?: string };
          if (
            typeof request.method === "string" &&
            (typeof request.id === "string" || typeof request.id === "number")
          ) {
            pendingRpcMethods.set(request.id, request.method);
          }
          addUiLog({
            widgetId: `${toolCallId}-modal`,
            serverId,
            direction: "host-to-ui",
            protocol: "mcp-apps",
            method: extractMethod(message, "mcp-apps"),
            message,
          });
        },
        onReceive: (message) => {
          const response = message as {
            id?: string | number;
            result?: unknown;
            error?: unknown;
          };
          const correlatedMethod =
            (response.result !== undefined || response.error !== undefined) &&
            (typeof response.id === "string" || typeof response.id === "number")
              ? pendingRpcMethods.get(response.id)
              : undefined;
          if (correlatedMethod && response.id !== undefined) {
            pendingRpcMethods.delete(response.id);
          }
          const method = correlatedMethod ?? extractMethod(message, "mcp-apps");
          // SEP-1865 App-Provided Tools: re-list when the modal app
          // signals a tools-list change. Mirrors the inline renderer's
          // `onReceive` hook so a `tool.update()` / `enable()` /
          // `disable()` from the modal app is reflected in the chat
          // snapshot's advertised aliases.
          if (method === "notifications/tools/list_changed" || method === "ui/notifications/sandbox-tools-changed") {
            const bridgeId = modalAppToolsBridgeIdRef.current;
            if (bridgeId) {
              void refreshAppProvidedTools(bridge, bridgeId, {
                force: true,
                surface: "modal",
                getIframeElement: () =>
                  modalSandboxRef.current?.getIframeElement() ?? null,
                isLive: () => modalAppToolsBridgeIdRef.current === bridgeId,
              });
            }
          }
          addUiLog({
            widgetId: `${toolCallId}-modal`,
            serverId,
            direction: "ui-to-host",
            protocol: "mcp-apps",
            method,
            message,
          });
        },
      }
    );

    let isActive = true;
    bridge.connect(transport).catch((error) => {
      if (!isActive) return;
      console.error("[MCP Apps] Modal bridge connection failed", error);
    });

    return () => {
      isActive = false;
      modalBridgeRef.current = null;
      // SEP-1865 App-Provided Tools: unregister on effect teardown
      // (component unmount or modalHtml refetch). Clearing the ref
      // first ensures any in-flight `listTools` short-circuits via
      // `isLive` and doesn't re-register after we've torn down.
      if (modalAppToolsBridgeIdRef.current) {
        const bridgeId = modalAppToolsBridgeIdRef.current;
        modalAppToolsBridgeIdRef.current = null;
        appToolsRegistry.getState().unregisterInstance(bridgeId);
      }
      bridge.close().catch(() => {});
    };
  }, [
    appToolsRegistry,
    modalHtml,
    open,
    addUiLog,
    serverId,
    toolCallId,
    registerBridgeHandlers,
    refreshAppProvidedTools,
    widgetPermissive,
    widgetCsp,
    widgetPermissions,
    hostContextRef,
    toolInputRef,
    toolOutputRef,
    hostInfo,
    effectiveHostCapabilities,
  ]);

  const modalCspMountRef = useRef<string | number | undefined>(undefined);
  const clearCspMount = host.debug?.clearCspMount;
  useEffect(
    () => () => {
      if (modalCspMountRef.current !== undefined) {
        clearCspMount?.(toolCallId, modalCspMountRef.current);
        modalCspMountRef.current = undefined;
      }
    },
    [open, modalHtml, toolCallId, clearCspMount]
  );

  const handleModalMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data) return;

    if (
      data.type === "mcpjam:csp-applied" &&
      (typeof data.mountId === "string" || typeof data.mountId === "number")
    ) {
      modalCspMountRef.current = data.mountId;
    }
    if (data.type === "mcpjam:csp-applied") {
      onCspApplied(event);
    } else if (data.type === "mcp-apps:csp-violation") {
      onCspViolation(event);
    }
    // `mcpjam:view-mode` also arrives here (the modal mounts its own view).
    // Deliberately ignored: the Sandbox Stack panel describes the inline
    // view, and both mount on the same origin, so recording the modal's
    // would just overwrite the inline one with an identical value.
  };

  // Modal chrome is host-injected (the inspector's design-system <Dialog>). A
  // host that doesn't supply `components.Modal` opts out of the modal surface.
  if (!Modal) return null;

  return (
    <Modal open={open} onClose={() => onOpenChange(false)} title={title}>
      <div className="flex-1 w-full h-full min-h-0 overflow-auto">
        {modalHtml && (
          <SandboxedIframe
            ref={modalSandboxRef}
            html={modalHtml}
            onRetryAdmission={retryAdmission}
            viewAdmission={host.services.prepareSandboxView ? {
              retrying,
              reportRecovery: host.services.reportRecovery,
              services: host.services,
              request: {
                source: sandboxSource, sourceReceipt, html: modalHtml,
                policy: { csp: widgetCsp, cspDirectives: widgetCspDirectives,
                  cspSubtypePolicy: widgetCspSubtypePolicy, permissive: widgetPermissive },
                mode: widgetPermissive || Object.keys(widgetCspDirectives ?? {}).length > 0 ? "debugger" : "declared",
              },
            } : undefined}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
            csp={widgetCsp}
            permissions={widgetPermissions}
            permissive={widgetPermissive}
            sandboxAttrs={widgetSandboxAttrs}
            allowFeatures={widgetAllowFeatures}
            cspDirectives={widgetCspDirectives}
            cspSubtypePolicy={widgetCspSubtypePolicy}
            clientContext={
              widgetClientContext
                ? { ...widgetClientContext, surface: "modal" }
                : undefined
            }
            browserStorage={widgetBrowserStorage}
            colorScheme={modalColorScheme}
            onMessage={handleModalMessage}
            title={`MCP App Modal: ${title}`}
            hostedMode={host.surface.hostedMode}
            sandboxOrigin={host.surface.sandboxOrigin}
            mountMode={widgetMountMode ?? host.surface.viewMountMode}
            viewSubdomainsEnabled={host.surface.viewSubdomainsEnabled}
            className="min-w-full border-0 rounded-md bg-transparent overflow-hidden"
            style={{
              height: "100%",
              minHeight: "400px",
              backgroundColor: "transparent",
            }}
          />
        )}
      </div>
    </Modal>
  );
}
