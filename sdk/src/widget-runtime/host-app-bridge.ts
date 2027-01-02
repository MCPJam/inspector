import { createToolInputProgress } from "./tool-input-progress.js";
/**
 * host-app-bridge.ts — framework-free MCP Apps host bridge surface (SEP-1865)
 *
 * The host-side AppBridge wiring, the capability-gated bridge handler
 * installation, and the iframe sandbox attribute construction, lifted out of the
 * inspector's React renderer so they can be reused outside React — specifically
 * by the eval browser harness, which must behave like the production renderer
 * when it mounts a widget in headless Chromium. Relocated to
 * `@mcpjam/sdk/widget-runtime` (Tier B Phase 2); the inspector's
 * `client/src/components/chat-v2/thread/mcp-apps/host-app-bridge.ts` now
 * re-exports from this subpath for back-compat.
 *
 * Design contract:
 *   - This module is PURE JS: no React, no DOM-effect ownership, no Zustand.
 *   - All host-environment effects (open a link, read a resource, dispatch a
 *     tool call, mutate display mode, animate the iframe) are injected as
 *     callbacks. The renderer binds its `useRef`/`useState`/`useCallback`
 *     machinery to these inputs; the harness binds its own.
 *   - The genuinely-shared *correctness surface* lives here verbatim:
 *     capability gating (advertise = enforce), the model-only visibility
 *     check, the matrix-gated `sendToolCancelled` policy, and the app-tool
 *     invocation lifecycle. The harness needs all of it to match production.
 *
 * React-specific concerns (state updates, refs, reconnection) stay in the
 * renderer. See the inspector's `mcp-apps-renderer.tsx` for the adapter that
 * consumes this.
 */

import * as apps from "@modelcontextprotocol/ext-apps/app-bridge";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { z } from "zod";

// app-bridge's extensionless type exports are not resolvable by NodeNext; same
// vendor declaration workaround as tool-result-schema.ts.
const { McpUiMessageRequestSchema } = apps as unknown as {
  McpUiMessageRequestSchema: z.ZodObject<{
    method: z.ZodLiteral<"ui/message">;
    params: z.ZodObject;
  }>;
};
// ext-apps' base ui/message schema strips params._meta. Owned extension
// dispatch must receive the full envelope before enforcing target/send policy.
const ownedMessageRequestSchema = McpUiMessageRequestSchema.extend({
  params: McpUiMessageRequestSchema.shape.params.extend({
    _meta: z.record(z.string(), z.unknown()).optional(),
  }),
});
class ExtensionAppBridge extends AppBridge {
  static preserveOwnedMessageMetadata(
    bridge: AppBridge,
    handler: NonNullable<HostBridgeCallbacks["onSendMessage"]>
  ) {
    // This is the inherited official bridge wrapper, not a module-identity
    // check. Retained bridges made before an HMR update need the same schema.
    (bridge as ExtensionAppBridge).replaceRequestHandler(
      ownedMessageRequestSchema,
      (request) => handler(request.params)
    );
  }
}
import {
  applyToolResultPolicy,
  type ToolResultPolicy,
} from "./tool-result-policy.js";
import { isWidgetToolBlocked } from "./tool-visibility.js";
import type { AppToolInvocationUpdate } from "./app-tool-invocations.js";

/**
 * ext-apps host types, derived from the `AppBridge` constructor signature
 * rather than imported by name.
 *
 * `@modelcontextprotocol/ext-apps/app-bridge`'s published `.d.ts` re-exports its
 * types through an extensionless `export * from "./types"`, which TypeScript's
 * NodeNext resolver cannot follow — importing `McpUiHostCapabilities` & co. by
 * name fails even this package's own typecheck (TS2460/TS2305) and would break
 * external NodeNext consumers of the published declarations. Deriving from the
 * `AppBridge` value (which IS resolvable — the class is declared inline in
 * app-bridge.d.ts) keeps the SDK on NodeNext and the emitted `.d.ts` clean.
 * This mirrors the `Parameters`/`ReturnType` derivation below, which already
 * pulls the bridge-handler param/result types off the `AppBridge` signature to
 * avoid importing the MCP v1 SDK types package directly.
 */
type AppBridgeCtorArgs = ConstructorParameters<typeof AppBridge>;
/** `McpUiHostCapabilities` — the resolved host capability surface (incl. sandbox). */
type McpUiHostCapabilities = AppBridgeCtorArgs[2];
/** `McpUiResourceCsp` — the sandbox CSP slice. */
type McpUiResourceCsp = NonNullable<
  NonNullable<McpUiHostCapabilities["sandbox"]>["csp"]
>;
/** `McpUiResourcePermissions` — the sandbox permissions slice. */
type McpUiResourcePermissions = NonNullable<
  NonNullable<McpUiHostCapabilities["sandbox"]>["permissions"]
>;
/** `McpUiHostContext` — the host-context options slice. */
type McpUiHostContext = NonNullable<
  NonNullable<AppBridgeCtorArgs[3]>["hostContext"]
>;

// Re-export the shared SEP-1865 visibility helpers and the iframe sandbox
// attribute resolver so harness consumers can pull the full host surface from
// a single framework-free module ("alongside the bridge").
export {
  getToolVisibility,
  isVisibleToModelOnly,
  isVisibleToAppOnly,
} from "./tool-visibility.js";
export {
  DEFAULT_IFRAME_SANDBOX,
  buildOuterAllowAttribute,
  buildOuterSandboxAttribute,
  resolveIframeSandboxPolicy,
} from "./iframe-sandbox-policy.js";

/* ------------------------------------------------------------------ *
 * Host AppBridge construction
 * ------------------------------------------------------------------ */

/**
 * Construct a host-side AppBridge with the resolved capabilities + sandbox
 * slice + host context. Mirrors the inline `new AppBridge(...)` the renderer
 * builds. The caller wires a transport and calls `bridge.connect(transport)`.
 */
export function createHostAppBridge(opts: {
  hostInfo: { name: string; version: string };
  hostCapabilities: Omit<McpUiHostCapabilities, "sandbox">;
  sandbox?: {
    csp?: McpUiResourceCsp;
    permissions?: McpUiResourcePermissions;
  };
  hostContext?: McpUiHostContext;
}): AppBridge {
  return new ExtensionAppBridge(
    null,
    opts.hostInfo,
    {
      ...opts.hostCapabilities,
      sandbox: opts.sandbox ?? {},
    },
    { hostContext: opts.hostContext ?? {} }
  );
}

/* ------------------------------------------------------------------ *
 * Bridge handler installation (the correctness surface)
 * ------------------------------------------------------------------ */

// Derive result/param types from the AppBridge handler signatures so we never
// import the MCP v1 SDK types package directly (forbidden in client/src by the
// `check:mcp-v1-runtime-imports` guard). The types flow through ext-apps.
type CallToolReturn = Awaited<ReturnType<NonNullable<AppBridge["oncalltool"]>>>;
type ReadResourceParams = Parameters<
  NonNullable<AppBridge["onreadresource"]>
>[0];
type ReadResourceReturn = Awaited<
  ReturnType<NonNullable<AppBridge["onreadresource"]>>
>;
type ListResourcesParams = Parameters<
  NonNullable<AppBridge["onlistresources"]>
>[0];
type ListResourcesReturn = Awaited<
  ReturnType<NonNullable<AppBridge["onlistresources"]>>
>;
type ListResourceTemplatesParams = Parameters<
  NonNullable<AppBridge["onlistresourcetemplates"]>
>[0];
type ListResourceTemplatesReturn = Awaited<
  ReturnType<NonNullable<AppBridge["onlistresourcetemplates"]>>
>;
type ListPromptsReturn = Awaited<
  ReturnType<NonNullable<AppBridge["onlistprompts"]>>
>;
type LoggingMessageParams = Parameters<
  NonNullable<AppBridge["onloggingmessage"]>
>[0];
type SizeChangeParams = Parameters<NonNullable<AppBridge["onsizechange"]>>[0];
type RequestDisplayModeParams = Parameters<
  NonNullable<AppBridge["onrequestdisplaymode"]>
>[0];
type RequestDisplayModeReturn = Awaited<
  ReturnType<NonNullable<AppBridge["onrequestdisplaymode"]>>
>;
type UpdateModelContextParams = Parameters<
  NonNullable<AppBridge["onupdatemodelcontext"]>
>[0];
type DownloadFileParams = Parameters<
  NonNullable<AppBridge["ondownloadfile"]>
>[0];
type DownloadFileReturn = Awaited<
  ReturnType<NonNullable<AppBridge["ondownloadfile"]>>
>;

export type WidgetDebugDirection = "host-to-ui" | "ui-to-host";

/**
 * The minimal slice of the MCP Apps capabilities matrix that the shared
 * correctness surface reads. `null` means "no matrix configured" (treat as
 * all-allowed), matching the renderer's `mcpAppsCapabilitiesRef.current`.
 */
export interface HostBridgeMatrix {
  /** Independent widget listing policy. Absent profiles retain the read gate. */
  serverResourcesList?: boolean;
  /** When false, suppress the side-channel `sendToolCancelled` notification. */
  toolCancelled?: boolean;
  /** When false, do not install the view-initiated teardown handler. */
  requestTeardown?: boolean;
  /**
   * Which halves of a tool result this host relays back to the widget.
   * Unlike the gates above — which decide whether a handler exists at all —
   * this one shapes the VALUE a live handler returns.
   */
  toolResult?: ToolResultPolicy;
}

/** Lifecycle of this app request while its owner waits for human input. */
export interface AppToolRequestContext {
  signal: AbortSignal;
  onInputPending(pending: boolean): void;
}

/**
 * Host-environment effects injected by the consumer. Every callback is
 * optional; an unset callback means the corresponding host behavior is a no-op
 * (the bridge handler is still installed when its capability is advertised, so
 * the widget sees a well-formed response).
 */
export interface HostBridgeCallbacks {
  /** Fires on `ui/initialize` completion. The renderer drives all of its
   *  init-time state from here (ready flag, display modes, app-provided-tools
   *  detection + auto-promote); the harness records render readiness. */
  onAppInitialized?: (bridge: AppBridge) => void;
  /** `ui/message` text content (host follow-up). */
  onSendFollowUp?: (text: string) => void;
  /** Complete owned message envelope; no first-text truncation. */
  onSendMessage?: (params: unknown) => Promise<Record<string, unknown>>;
  /** `ui/open-link`. */
  onOpenLink?: (url: string) => void;
  /** Dedicated admitted plugin navigation; never opens an OS/browser URL. */
  onOpenAppLink?: (url: string) => Promise<void>;
  /** App-initiated `tools/call` dispatcher. Resolves to a CallToolResult. */
  onCallTool?: (
    name: string,
    args: Record<string, unknown>,
    context?: AppToolRequestContext
  ) => Promise<CallToolReturn>;
  /** App-tool invocation lifecycle updates (running/success/error). */
  onAppToolInvocation?: (update: AppToolInvocationUpdate) => void;
  /** `resources/read`. */
  onReadResource?: (uri: string) => Promise<ReadResourceReturn>;
  /** Full resource request and cancellation context for owned file resources. */
  onReadResourceV2?: (
    params: ReadResourceParams,
    extra: Parameters<NonNullable<AppBridge["onreadresource"]>>[1]
  ) => Promise<ReadResourceReturn>;
  /** `resources/list`. */
  onListResources?: (
    params: ListResourcesParams
  ) => Promise<ListResourcesReturn>;
  /** `resources/templates/list`. */
  onListResourceTemplates?: (
    params: ListResourceTemplatesParams
  ) => Promise<ListResourceTemplatesReturn>;
  /** `prompts/list`. */
  onListPrompts?: () => Promise<ListPromptsReturn>;
  /** `logging/message`. */
  onLoggingMessage?: (params: LoggingMessageParams) => void;
  /** `ui/notifications/size-changed`. */
  onSizeChange?: (params: SizeChangeParams) => void;
  /** `ui/request-display-mode`. Returns the granted mode. */
  onRequestDisplayMode?: (
    params: RequestDisplayModeParams
  ) => Promise<RequestDisplayModeReturn> | RequestDisplayModeReturn;
  /** `ui/update-model-context`. */
  onUpdateModelContext?: (
    toolCallId: string,
    params: UpdateModelContextParams
  ) => void;
  /** Owned extension response, including its model-context update receipt. */
  onUpdateModelContextV2?: (
    toolCallId: string,
    params: UpdateModelContextParams
  ) => Promise<{ _meta?: Record<string, unknown> }>;
  /** `ui/download-file`. */
  onDownloadFile?: (
    params: DownloadFileParams
  ) => Promise<DownloadFileReturn> | DownloadFileReturn;
  /** `ui/notifications/request-teardown` (after host-side teardownResource). */
  onRequestTeardown?: (toolCallId: string) => void;
}

export interface RegisterHostBridgeHandlersOptions {
  /**
   * Resolved host capabilities (vendor-trait surface advertised in
   * `ui/initialize`). Widget listing is a separate behavior in the matrix.
   */
  effectiveHostCapabilities: Omit<McpUiHostCapabilities, "sandbox">;
  /** Read the MCP Apps capabilities matrix at call/registration time. */
  getMatrix?: () => HostBridgeMatrix | null;
  /** Local host policy, separate from the advertised capabilities. */
  getBlockModelOnlyCalls?: () => boolean | undefined;
  /** Look up tool metadata by name for the model-only visibility check. */
  getToolMetadata?: (name: string) => Record<string, unknown> | undefined;
  /** Current parent tool-call id (correlates app-tool invocations + teardown). */
  getToolCallId?: () => string;
  /** Monotonic sequence source for app-tool invocation ids. Defaults to an
   *  internal per-registration counter; the renderer passes a shared ref so
   *  inline + modal bridges never collide on an invocation id. */
  nextInvocationSequence?: () => number;
  /** Host-environment effect callbacks. */
  callbacks: HostBridgeCallbacks;
  /** Diagnostic sink (traffic / widget-debug). */
  onWidgetDebug?: (
    direction: WidgetDebugDirection,
    method: string,
    data: Record<string, unknown>
  ) => void;
}

/** Error a widget gets for `resources/read` when the host advertises no
 * `serverResources`. Shared with the eval harness's direct-binding guard. */
export const RESOURCE_READS_DISABLED_MESSAGE =
  "This host does not allow resource reads.";

/**
 * Install the SEP-1865 host bridge handlers on `bridge`, gated by
 * `effectiveHostCapabilities` and the capabilities matrix. This is the
 * production correctness surface — capability gating, model-only visibility,
 * matrix-gated `sendToolCancelled`, and the app-tool invocation lifecycle —
 * lifted out of the React renderer so the eval harness shares it verbatim.
 */
export function registerHostBridgeHandlers(
  bridge: AppBridge & {
    // AppBridge declares connect directly; its inherited transport is hidden by
    // extensionless vendor declarations under NodeNext module resolution.
    readonly transport?: Pick<Parameters<AppBridge["connect"]>[0], "send">;
  },
  options: RegisterHostBridgeHandlersOptions
): void {
  const {
    effectiveHostCapabilities,
    getMatrix,
    getToolMetadata,
    getBlockModelOnlyCalls,
    getToolCallId,
    callbacks,
    onWidgetDebug,
  } = options;

  let internalSeq = 0;
  const nextSeq = options.nextInvocationSequence ?? (() => internalSeq++);
  const currentToolCallId = () => getToolCallId?.() ?? "";

  bridge.oninitialized = () => {
    callbacks.onAppInitialized?.(bridge);
  };

  // Advertised handlers use `effectiveHostCapabilities`. Listing has its own policy.
  // They are a SEPARATE surface from the `window.openai` shim; folding the
  // shim matrix in here would break the advertise = enforce contract.
  if (effectiveHostCapabilities.message) {
    bridge.onmessage = async (params) => {
      if (callbacks.onSendMessage) return await callbacks.onSendMessage(params);
      const { content } = params;
      // Cast the ui/message content-block array to a minimal structural element
      // type so this line typechecks under BOTH resolution modes this source is
      // compiled in: the SDK's own NodeNext build (where the ext-apps content
      // type degrades across app-bridge's unresolvable extensionless
      // `export *`, so `item` would be implicit-any) and the inspector's
      // bundler resolution (where `content` is the precise `ContentBlock` union
      // and `.text` is absent on non-text members). Runtime behavior unchanged.
      const items = content as ReadonlyArray<{ type?: string; text?: string }>;
      const textContent = items
        .filter((item) => item.type === "text" && typeof item.text === "string")
        .map((item) => item.text)
        .join("\n");
      if (textContent) {
        callbacks.onSendFollowUp?.(textContent);
      }
      return {};
    };
  }

  if (effectiveHostCapabilities.message && callbacks.onSendMessage) {
    ExtensionAppBridge.preserveOwnedMessageMetadata(
      bridge,
      callbacks.onSendMessage
    );
  }

  if (effectiveHostCapabilities.openLinks) {
    bridge.onopenlink = async ({ url }) => {
      if (/^(?:codex|chatgpt):|^https:\/\/chatgpt\.com\/plugins\//.test(url)) {
        if (!callbacks.onOpenAppLink) return { isError: true };
        try {
          await callbacks.onOpenAppLink(url);
          return {};
        } catch {
          return { isError: true };
        }
      }

      // The URL is widget-controlled and flows into the host's `window.open`.
      // Only http(s) may be opened — `javascript:`/`data:`/`vbscript:`/`file:`
      // and other schemes would let a malicious widget run script or smuggle
      // content in the host origin. Per the ext-apps `App.openLink` contract, a
      // host policy block resolves `{ isError: true }` (the widget's documented
      // `const { isError } = await app.openLink(...)` path); a throw is reserved
      // for transport/timeout, so we must NOT throw here or the widget's fallback
      // never runs and it may surface an unhandled rejection.
      let scheme: string | undefined;
      if (url) {
        try {
          scheme = new URL(url).protocol;
        } catch {
          scheme = undefined;
        }
      }
      if (scheme !== "http:" && scheme !== "https:") {
        return { isError: true };
      }
      // A host that advertises `openLinks` but has nothing to open the link
      // with (the eval run page) must not tell the app it opened.
      if (!callbacks.onOpenLink) return { isError: true };
      callbacks.onOpenLink(url);
      return {};
    };
  }

  if (effectiveHostCapabilities.serverTools) {
    // Matrix-gated `sendToolCancelled`: Microsoft 365 Copilot does not deliver
    // `ui/notifications/tool-cancelled`; simulated Copilot hosts must not see
    // the cancelled callback even when the underlying tool throws. The handler
    // still THROWS so the request/response path reports an error to the widget
    // — only the side-channel notification is suppressed.
    const sendToolCancelledIfAllowed = (reason: string) => {
      const matrix = getMatrix?.() ?? null;
      if (matrix !== null && matrix.toolCancelled === false) return;
      // Best-effort, like `teardownResource` below: the app-tool call that
      // failed may itself be what tore the widget down (unmount, teardown,
      // navigation), so by the time we report the cancellation the bridge can
      // already be disconnected and `notification()` rejects with "Not
      // connected". Nobody awaits this notification, so an unguarded reject
      // surfaces as an unhandled rejection and gets captured as a crash.
      void Promise.resolve(bridge.sendToolCancelled({ reason })).catch(
        () => {}
      );
    };
    bridge.oncalltool = async ({ name, arguments: args, _meta }, extra) => {
      const calledToolMeta = getToolMetadata?.(name);
      if (isWidgetToolBlocked(calledToolMeta, getBlockModelOnlyCalls?.())) {
        const error = new Error(
          `Tool "${name}" is not callable by apps (visibility: model-only)`
        );
        sendToolCancelledIfAllowed(error.message);
        throw error;
      }

      const invocationInput = (args ?? {}) as Record<string, unknown>;
      const parentToolCallId = currentToolCallId();
      const invocationId = `${parentToolCallId}:app-tool:${nextSeq()}`;
      const startedAt = Date.now();
      callbacks.onAppToolInvocation?.({
        id: invocationId,
        parentToolCallId,
        toolName: name,
        input: invocationInput,
        status: "running",
        startedAt,
      });

      if (!callbacks.onCallTool) {
        const error = new Error("Tool calls not supported");
        callbacks.onAppToolInvocation?.({
          id: invocationId,
          parentToolCallId,
          toolName: name,
          input: invocationInput,
          errorText: error.message,
          status: "error",
          startedAt,
          completedAt: Date.now(),
        });
        sendToolCancelledIfAllowed(error.message);
        throw error;
      }

      const requestTransport = bridge.transport;
      const token = _meta?.progressToken;
      const inputProgress = createToolInputProgress(
        extra.signal,
        token === undefined
          ? undefined
          : (progress) => {
              extra.signal.throwIfAborted();
              // Standard progress is tied to this request's original transport.
              if (!requestTransport || bridge.transport !== requestTransport)
                throw new Error("App request transport is no longer connected");
              return requestTransport.send(
                {
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: { progressToken: token, progress },
                },
                { relatedRequestId: extra.requestId }
              );
            },
        (error) =>
          onWidgetDebug?.("host-to-ui", "notifications/progress", {
            error: error instanceof Error ? error.message : String(error),
          })
      );
      try {
        const rawResult = await callbacks.onCallTool(name, invocationInput, {
          signal: extra.signal,
          onInputPending: inputProgress.setPending,
        });
        // Shape the result BEFORE recording the invocation, so the
        // inspector's app-tool panel shows what the widget actually
        // received rather than what the server sent. A host that strips
        // `structuredContent` is invisible to the widget author otherwise.
        const result = applyToolResultPolicy(
          rawResult,
          getMatrix?.()?.toolResult
        );
        callbacks.onAppToolInvocation?.({
          id: invocationId,
          parentToolCallId,
          toolName: name,
          input: invocationInput,
          output: result,
          status: "success",
          startedAt,
          completedAt: Date.now(),
        });
        return result;
      } catch (error) {
        const errorText =
          error instanceof Error ? error.message : String(error);
        callbacks.onAppToolInvocation?.({
          id: invocationId,
          parentToolCallId,
          toolName: name,
          input: invocationInput,
          errorText,
          status: "error",
          startedAt,
          completedAt: Date.now(),
        });
        sendToolCancelledIfAllowed(errorText);
        throw error;
      } finally {
        inputProgress.dispose();
      }
    };
  }

  const allowListing =
    getMatrix?.()?.serverResourcesList ??
    !!effectiveHostCapabilities.serverResources;
  if (allowListing) {
    bridge.onlistresources = async (params) => {
      if (!callbacks.onListResources) {
        return { resources: [] } as ListResourcesReturn;
      }
      return callbacks.onListResources(params);
    };
  }

  if (effectiveHostCapabilities.serverResources) {
    bridge.onreadresource = async (params, extra) => {
      if (callbacks.onReadResourceV2)
        return callbacks.onReadResourceV2(params, extra);
      const { uri } = params;
      if (!callbacks.onReadResource) {
        throw new Error("Resource reads not supported");
      }
      return callbacks.onReadResource(uri);
    };

    bridge.onlistresourcetemplates = async (params) => {
      if (!callbacks.onListResourceTemplates) {
        return { resourceTemplates: [] } as ListResourceTemplatesReturn;
      }
      return callbacks.onListResourceTemplates(params);
    };
  } else {
    // Unhandled, the read would still get -32601 but as "Method not found",
    // which reads like a broken host. Keep the code and name the cause.
    bridge.onreadresource = async () => {
      throw Object.assign(new Error(RESOURCE_READS_DISABLED_MESSAGE), {
        code: -32601,
      });
    };
  }

  // onlistprompts: unconditional — no serverPrompts cap in SEP-1865.
  bridge.onlistprompts = async () => {
    if (!callbacks.onListPrompts) {
      return { prompts: [] } as ListPromptsReturn;
    }
    return callbacks.onListPrompts();
  };

  if (effectiveHostCapabilities.logging) {
    bridge.onloggingmessage = (params) => {
      callbacks.onLoggingMessage?.(params);
    };
  }

  // Size changes are unconditional in the renderer (the host shell owns layout).
  bridge.onsizechange = (params) => {
    callbacks.onSizeChange?.(params);
  };

  bridge.onrequestdisplaymode = async (params) => {
    if (callbacks.onRequestDisplayMode) {
      return callbacks.onRequestDisplayMode(params);
    }
    // No host display-mode policy → echo the requested mode (default inline).
    return { mode: params.mode ?? "inline" } as RequestDisplayModeReturn;
  };

  if (effectiveHostCapabilities.updateModelContext) {
    bridge.onupdatemodelcontext = async (params) => {
      if (callbacks.onUpdateModelContextV2)
        return callbacks.onUpdateModelContextV2(currentToolCallId(), params);
      callbacks.onUpdateModelContext?.(currentToolCallId(), params);
      return {};
    };
  }

  if (effectiveHostCapabilities.downloadFile) {
    bridge.ondownloadfile = async (params) => {
      // Nothing to save the file with (the eval run page): say the download
      // did not happen rather than report a save that never ran.
      if (!callbacks.onDownloadFile) {
        return { isError: true } as DownloadFileReturn;
      }
      return callbacks.onDownloadFile(params);
    };
  }

  // `requestTeardown` is a behavior gate on the matrix (not a wire-advertised
  // host capability); presets that set it false simulate hosts that ignore
  // view-initiated teardown by leaving the handler unassigned.
  if ((getMatrix?.() ?? null)?.requestTeardown !== false) {
    bridge.onrequestteardown = async () => {
      // Capture the teardown target BEFORE awaiting: the renderer adapter backs
      // `getToolCallId` with a live ref, so a prop swap during the round-trip
      // could otherwise unmount a newer widget than the one that asked to close.
      const toolCallId = currentToolCallId();
      onWidgetDebug?.("ui-to-host", "ui/notifications/request-teardown", {});
      try {
        await bridge.teardownResource({});
      } catch (err) {
        // Teardown is best-effort; proceed to unmount even if the view never
        // acks so a misbehaving widget can't block its own removal.
        onWidgetDebug?.("host-to-ui", "ui/resource-teardown", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      callbacks.onRequestTeardown?.(toolCallId);
    };
  }
}
