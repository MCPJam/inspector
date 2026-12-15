import type { RetainedResourceProof } from "@/shared/retained-app-resources";
import type { McpWidgetExecutionContext } from "@/shared/mcp-tool-origin-metadata";
import { useBoundWidgetResources } from "./bound-widget-resources";
import { OwnedModelApp } from "@/components/host-workspace/OwnedModelApp";
import {
  serverDisplayName,
  usePluginIconDirectory,
} from "@/components/host-workspace/plugin-icon-directory";
import { PLUGIN_MODEL_APP_META, type PluginModelApp } from "@/shared/plugin-model-app";
import { WidgetPlaceholder } from "@mcpjam/chat-ui";
import { useWidgetPresentation } from "./widget-presentation";
import type { ContentBlock } from "@modelcontextprotocol/client";
import { MCPAppsRenderer } from "./mcp-apps/mcp-apps-renderer";
import { InspectorWidgetHostProvider } from "./mcp-apps/use-widget-host";
import { useDownloadConfirmation } from "./mcp-apps/use-download-confirmation";
import type { ToolState } from "./mcp-apps/useToolInputStreaming";
import type { ToolRenderOverride } from "./tool-render-overrides";
import {
  detectUIType,
  getUIResourceUri,
  UIType,
} from "@/lib/mcp-ui/mcp-apps-utils";
import { getToolServerId, type ToolServerMap } from "@/lib/apis/mcp-tools-api";
import {
  readToolResultMeta,
  readToolResultServerId,
} from "@/lib/tool-result-utils";
// DisplayMode comes from the WidgetHost contract module (re-exported there) so
// this cluster file stays free of `@/stores` (Tier-B guard).
import type { DisplayMode } from "./mcp-apps/widget-host";
import type { AppToolInvocationUpdate } from "./app-tool-invocations";

import { isFailedWidgetResult } from "./widget-result-policy";

export interface WidgetReplayProps {
  attributedModelApp?: PluginModelApp;
  widgetContext?: McpWidgetExecutionContext;
  resourceProof?: RetainedResourceProof;
  /** The host could not bind this App to its account, so it must not load on another. */
  resourceRefused?: boolean;
  chatSessionId?: string;
  /** Original call attribution, already resolved from provider metadata. */
  serverId?: string;
  toolName: string;
  toolCallId?: string;
  toolState?: ToolState;
  toolInput?: Record<string, unknown> | null;
  toolOutput?: unknown;
  rawOutput?: unknown;
  toolErrorText?: string;
  toolMetadata?: Record<string, unknown>;
  toolsMetadata?: Record<string, Record<string, any>>;
  toolServerMap?: ToolServerMap;
  /**
   * Overrides the `toolResponseMetadata` (window.openai.toolResponseMetadata)
   * the widget receives. Used when the visible result came from a re-Run, whose
   * fresh `_meta` must reach the widget while `rawOutput` stays the original so
   * serverId / uiType / binding derivation is unaffected.
   */
  toolResponseMetadataOverride?: Record<string, unknown>;
  renderOverride?: ToolRenderOverride;
  onSendFollowUp?: (text: string) => void;
  onCallTool?: (
    toolName: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  onAppToolInvocationChange?: (invocation: AppToolInvocationUpdate) => void;
  onWidgetStateChange?: (toolCallId: string, state: unknown) => void;
  onModelContextUpdate?: (
    toolCallId: string,
    context: {
      content?: ContentBlock[];
      structuredContent?: Record<string, unknown>;
    },
  ) => void;
  pipWidgetId?: string | null;
  fullscreenWidgetId?: string | null;
  onRequestPip?: (toolCallId: string) => void;
  onExitPip?: (toolCallId: string) => void;
  onRequestFullscreen?: (toolCallId: string) => void;
  onExitFullscreen?: (toolCallId: string) => void;
  onRequestTeardown?: (toolCallId: string, displayWidgetId?: string) => void;
  displayMode?: DisplayMode;
  onDisplayModeChange?: (mode: DisplayMode) => void;
  onAppSupportedDisplayModesChange?: (modes: DisplayMode[] | undefined) => void;
  /**
   * Host policy gate: returns whether the active host advertises the MCP UI
   * extension for the tool's server. Injected by the caller (PartSwitch), which
   * owns the inspector host-capabilities context; WidgetReplay applies it with
   * its own resolved `serverId`. Defaults to permissive (`() => true`), matching
   * the legacy `hostSupportsWidgetRendering(undefined) === true` behavior for
   * surfaces mounted without a host-capabilities scope (keeps this cluster file
   * free of `@/contexts` / `@/lib/host-capabilities` per the Tier-B guard).
   */
  resolveHostSupportsWidget?: (serverId: string | undefined) => boolean;
  minimalMode?: boolean;
  /** Tier 2 recorder — forwarded to MCPAppsRenderer. Default off. */
  recordMode?: boolean;
  onRecorderStep?: (step: unknown, elementText?: string) => void;
  onRecorderReady?: () => void;
  /** Replay controller publisher — forwarded to MCPAppsRenderer. */
  onReplayControllerReady?: (
    replay:
      | ((step: unknown) => Promise<{
          ok: boolean;
          reason?: string;
          deferred?: string;
        }>)
      | null,
  ) => void;
}

export function WidgetReplay(props: WidgetReplayProps) {
  const presentation = useWidgetPresentation();
  if (presentation === "placeholder") {
    return <WidgetPlaceholder toolName={props.toolName} />;
  }
  return <LiveWidgetReplay {...props} />;
}

function LiveWidgetReplay({
  attributedModelApp,
  widgetContext,
  resourceProof,
  resourceRefused,
  chatSessionId,
  serverId: attributedServerId,
  toolName,
  toolCallId,
  toolState,
  toolInput,
  toolOutput,
  rawOutput,
  toolErrorText,
  toolMetadata,
  toolsMetadata = {},
  toolServerMap = {},
  toolResponseMetadataOverride,
  renderOverride,
  onSendFollowUp,
  onCallTool,
  onAppToolInvocationChange,
  onWidgetStateChange,
  onModelContextUpdate,
  pipWidgetId,
  fullscreenWidgetId,
  onRequestPip,
  onExitPip,
  onRequestFullscreen,
  onExitFullscreen,
  onRequestTeardown,
  displayMode,
  onDisplayModeChange,
  onAppSupportedDisplayModesChange,
  resolveHostSupportsWidget = () => true,
  minimalMode = false,
  recordMode,
  onRecorderStep,
  onRecorderReady,
  onReplayControllerReady,
}: WidgetReplayProps) {
  const bindResources = useBoundWidgetResources(widgetContext ?? resourceProof);
  const effectiveToolMeta =
    renderOverride?.toolMetadata ??
    toolMetadata ??
    readToolResultMeta(rawOutput);
  const resolvedToolOutput = toolOutput ?? rawOutput;
  const uiType = detectUIType(effectiveToolMeta, rawOutput ?? toolOutput);
  const uiResourceUri =
    renderOverride?.resourceUri ?? getUIResourceUri(uiType, effectiveToolMeta);
  // The caller's id already starts from the override's and names a server
  // this app can reach (a local build's restored snapshot holds a Convex id).
  const serverId =
    attributedServerId ??
    renderOverride?.serverId ??
    readToolResultServerId(rawOutput) ??
    getToolServerId(toolName, toolServerMap);
  const hasCachedHtmlForOffline = !!renderOverride?.cachedWidgetHtmlUrl;

  // SEP-1865 `ui/download-file` confirmation. Called before any early return so
  // hook order stays stable; supplies `onConfirmDownload` + the modal element.
  const { confirmDownload, dialog: downloadConfirmDialog } =
    useDownloadConfirmation();
  // Headers and side-panel tabs name the saved server, never its raw id.
  const iconDirectory = usePluginIconDirectory();

  // Single-path routing: every UI-bearing tool (Apps SDK, MCP Apps, or
  // dual-metadata) renders through MCPAppsRenderer. Whether the OpenAI
  // compatibility runtime is injected is controlled by the selected
  // client/host profile so host simulation stays honest.
  //
  // Defense-in-depth host gate: the primary check lives in PartSwitch
  // (which decides between ToolPart and WidgetReplay). Re-checking here
  // means a host that strips the MCP UI extension never renders a widget
  // even on code paths that mount WidgetReplay directly (transcript
  // thread, trace viewer adapters, future callers). The caller injects
  // `resolveHostSupportsWidget` (PartSwitch binds it to the inspector
  // host-capabilities context); `serverId` (computed above) is passed
  // through so any per-server `clientCapabilities` override is honored,
  // matching `initialize`.
  const hasUi =
    resolveHostSupportsWidget(serverId ?? undefined) &&
    (attributedModelApp !== undefined ||
      uiType === UIType.MCP_APPS ||
      uiType === UIType.OPENAI_SDK ||
      uiType === UIType.OPENAI_SDK_AND_MCP_APPS);
  // The download-confirm dialog rides EVERY return path below, not just the
  // success one. `useDownloadConfirmation` stays mounted here across re-renders,
  // so if a `ui/download-file` prompt is open when we drop into a guard (host
  // capability toggled off, tool state flips, load error), omitting the dialog
  // would strand the pending promise — the widget's `onDownloadFile` hangs and
  // the one-at-a-time guard auto-denies all future downloads. Keeping it mounted
  // leaves the prompt resolvable; it renders nothing while idle.
  if (
    !hasUi ||
    toolErrorText ||
    isFailedWidgetResult(rawOutput) ||
    isFailedWidgetResult(toolOutput)
  )
    return downloadConfirmDialog;

  if (
    toolState !== "output-available" &&
    toolState !== "approval-requested" &&
    toolState !== "output-denied" &&
    toolState !== "input-streaming" &&
    toolState !== "input-available"
  ) {
    return downloadConfirmDialog;
  }

  if (resourceRefused)
    return (
      <>
        <div className="rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          This App could not confirm the account it was made with. Send your
          message again to open it.
        </div>
        {downloadConfirmDialog}
      </>
    );

  if (
    (!serverId && !hasCachedHtmlForOffline) ||
    (!uiResourceUri && !hasCachedHtmlForOffline && !attributedModelApp) ||
    !toolCallId
  ) {
    return (
      <>
        <div className="border border-destructive/40 bg-destructive/10 text-destructive text-xs rounded-md px-3 py-2">
          Failed to load server id or resource uri for MCP App.
        </div>
        {downloadConfirmDialog}
      </>
    );
  }

  // Tool response `_meta` for window.openai.toolResponseMetadata.
  // Computed from `rawOutput` so the `{ value, _meta }` wrapper case
  // (where `toolOutput` is the unwrapped value and lacks `_meta`)
  // resolves correctly via readToolResultMeta's two-level check.
  const toolResponseMetadata = (toolResponseMetadataOverride ??
    readToolResultMeta(rawOutput) ??
    readToolResultMeta(toolOutput)) as Record<string, unknown> | undefined;

  // The relocated renderer reads its host via the package `useWidgetHost()`
  // context. Provide it here — this is the inline mount boundary for every
  // surface that renders <WidgetReplay> (chat thread, tools panel, transcript)
  // and only runs the host-composing hook once a widget actually mounts.
  const widget = (
    <MCPAppsRenderer
      chatSessionId={chatSessionId}
      serverId={serverId ?? "offline-view"}
      serverName={serverDisplayName(
        serverId ?? "offline-view",
        iconDirectory,
      )}
      toolCallId={toolCallId}
      toolName={toolName}
      toolState={toolState}
      toolInput={toolInput ?? undefined}
      toolOutput={resolvedToolOutput}
      toolResponseMetadata={toolResponseMetadata ?? null}
      toolErrorText={toolErrorText}
      resourceUri={uiResourceUri ?? "mcp://offline/view"}
      toolMetadata={effectiveToolMeta}
      toolsMetadata={toolsMetadata}
      onSendFollowUp={onSendFollowUp}
      onCallTool={onCallTool}
      onAppToolInvocationChange={onAppToolInvocationChange}
      onWidgetStateChange={onWidgetStateChange}
      onModelContextUpdate={onModelContextUpdate}
      pipWidgetId={pipWidgetId}
      fullscreenWidgetId={fullscreenWidgetId}
      onRequestPip={onRequestPip}
      onExitPip={onExitPip}
      displayMode={displayMode}
      onDisplayModeChange={onDisplayModeChange}
      onRequestFullscreen={onRequestFullscreen}
      onExitFullscreen={onExitFullscreen}
      onAppSupportedDisplayModesChange={onAppSupportedDisplayModesChange}
      onRequestTeardown={onRequestTeardown}
      onConfirmDownload={confirmDownload}
      isOffline={renderOverride?.isOffline}
      cachedWidgetHtmlUrl={renderOverride?.cachedWidgetHtmlUrl}
      liveFetchPreferred={renderOverride?.liveFetchPreferred}
      widgetCsp={renderOverride?.widgetCsp}
      widgetPermissions={renderOverride?.widgetPermissions}
      widgetPermissive={renderOverride?.widgetPermissive}
      prefersBorder={renderOverride?.prefersBorder}
      injectedOpenAiCompat={renderOverride?.injectedOpenAiCompat}
      injectedOpenAiCompatCapabilities={
        renderOverride?.injectedOpenAiCompatCapabilities
      }
      initialWidgetState={renderOverride?.initialWidgetState}
      minimalMode={minimalMode}
      recordMode={recordMode}
      onRecorderStep={onRecorderStep}
      onRecorderReady={onRecorderReady}
      onReplayControllerReady={onReplayControllerReady}
    />
  );
  const modelApp =
    attributedModelApp ??
    readToolResultMeta(rawOutput)?.[PLUGIN_MODEL_APP_META] ??
    readToolResultMeta(toolOutput)?.[PLUGIN_MODEL_APP_META];
  if (modelApp !== undefined)
    return (
      <>
        <OwnedModelApp
          marker={modelApp}
          renderProps={widget.props}
          replay={renderOverride?.restoredChat && !renderOverride.readOnly}
        />
        {downloadConfirmDialog}
      </>
    );
  return (
    <InspectorWidgetHostProvider bindResources={bindResources}>
      {widget}
      {downloadConfirmDialog}
    </InspectorWidgetHostProvider>
  );
}
