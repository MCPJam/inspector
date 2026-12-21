import { JsonEditor } from "@/components/ui/json-editor";
import {
  useComposerForms,
  useComposerFormsApi,
} from "@/components/elicitation/composer-form-store";
import { useExtensionLaunchHealth } from "@/lib/use-extension-launch-health";
import type { ExtensionLaunchObservation, ExtensionLaunchProfile } from "@/lib/extension-launch-health";
import { withModelAppResources } from "./model-app-resources";
import { withLocalFileHost } from "./local-file-host";
import { useWorkspaceFileActions } from "./file-actions";
import { negotiateRetainedAppHost, withCurrentHostContext } from "./retained-app-host";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  WidgetHostProvider,
  MCPAppsRenderer,
  type MCPAppsRendererProps,
  type WidgetHost,
} from "@mcpjam/widget-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@mcpjam/design-system/dialog";
import {
  pluginModelAppSchema,
  type PluginModelApp,
  PLUGIN_MODEL_APP_META,
  withoutModelAppControl,
} from "@/shared/plugin-model-app";
import {
  useClientPageServices,
  type AuthFetch,
} from "@/components/client-workspace/client-page-services";
import { useWidgetHost } from "../chat-v2/thread/mcp-apps/use-widget-host";
import type { PluginMessageIntent } from "@/shared/plugin-message";
import type { AppMessageSender } from "@/lib/app-message-dispatch";
import type { ContextAttachment } from "../chat-v2/chat-input/attachments/context-attachment-chip";
import { withAppMessages, prepareNewAppMessage } from "./app-message";
import { useAppContext, withAppContext } from "./use-app-context";
import {
  serverDisplayName,
  usePluginIconDirectory,
  useServerIconSources,
} from "./plugin-icon-directory";
import { createThreadAppHost } from "./thread-app-host";
import type { DisplayBehavior } from "@mcpjam/sdk/widget-runtime";
import {
  createThreadAppApi,
  ThreadAppError,
  type ThreadAppHandle,
  type AppApproval,
} from "./thread-app-api";

/** Model Apps hold a 30-minute lease on the server; renew well inside it. */
const MODEL_APP_RENEW_INTERVAL_MS = 10 * 60_000;

export interface ModelAppWorkspaceScope {
  key: string;
  projectId: string;
  hostId: string;
  workspaceId: string;
}
type ModelMessageSource = {
  serverId: string;
  threadId: string;
  isLive: () => boolean;
};
export interface OwnedModelAppPorts {
  canInvoke?: () => boolean;
  registerMessageSource: (
    token: string,
    source: ModelMessageSource,
    owner: Pick<ModelAppWorkspaceScope, "projectId" | "hostId" | "workspaceId">,
  ) => () => void;
  publishContext: (
    token: string,
    attachments: ContextAttachment[] | null,
    owner: Pick<ModelAppWorkspaceScope, "projectId" | "hostId" | "workspaceId">,
    /** Shown in the composer but kept out of turns (see `useAppContext`). */
    options?: { detached?: boolean },
  ) => void;
  sendMessage: AppMessageSender;
  /** The client's display behavior when the App opened (presentation only). */
  displayBehavior?: DisplayBehavior;
  /** Compare lanes publish context without accepting App-initiated messages. */
  messagesEnabled?: boolean;
  observeLaunch?: (token: string) => ExtensionLaunchObservation | undefined;
  /** Which client profile App messages are counted under. */
  profile?: ExtensionLaunchProfile;
}
const ModelAppPortsContext = createContext<OwnedModelAppPorts | null>(null);
/** Root composer owns publication and dispatch; render leaves own no chat session. */
export const OwnedModelAppPortsProvider = ModelAppPortsContext.Provider;

export function useOwnedModelAppWorkspace(
  sendMessage: OwnedModelAppPorts["sendMessage"],
  scope: ModelAppWorkspaceScope | null,
  /** The client's current Model context toggle. Off hides every App's
   * context from the composer and the next turn in the same render; the Apps
   * keep running and their context returns when it is turned back on. */
  contextEnabled = true,
  /** The client's display behavior; read by each App when it opens. */
  displayBehavior?: DisplayBehavior,
  launchProfile: ExtensionLaunchProfile = "chatgpt",
) {
  // Rotate synchronously: old asynchronous publications cannot enter a new chat,
  // even before the previous leaf's passive cleanup has run.
  const identity = scope
    ? JSON.stringify([
        scope.key,
        scope.projectId,
        scope.hostId,
        scope.workspaceId,
      ])
    : null;
  const launchHealth = useExtensionLaunchHealth(identity);
  const { authFetch } = useClientPageServices();
  const observeLaunch = useCallback((token: string) =>
    identity ? launchHealth.begin(token, "thread", launchProfile) : undefined,
    [identity, launchHealth, launchProfile]);
  const current = useRef({
    identity,
    epoch: 0,
    sources: new Map<string, ModelMessageSource>(),
  });
  if (current.current.identity !== identity)
    current.current = {
      identity,
      epoch: current.current.epoch + 1,
      sources: new Map(),
    };
  const epoch = current.current.epoch;
  const [state, setState] = useState<{
    epoch: number;
    contexts: Record<string, ContextAttachment[]>;
    detached: ReadonlySet<string>;
  }>({ epoch, contexts: {}, detached: new Set() });
  const publishContext = useCallback<OwnedModelAppPorts["publishContext"]>(
    (token, attachments, owner, options) => {
      if (
        !scope ||
        current.current.epoch !== epoch ||
        owner.projectId !== scope.projectId ||
        owner.hostId !== scope.hostId ||
        owner.workspaceId !== scope.workspaceId
      )
        return;
      setState((previous) => {
        if (current.current.epoch !== epoch) return previous;
        const same = previous.epoch === epoch;
        const contexts = same ? previous.contexts : {};
        const held = same ? previous.detached : new Set<string>();
        const detached = attachments !== null && !!options?.detached;
        if (attachments === null) {
          if (!(token in contexts)) return previous;
          const next = { ...contexts };
          delete next[token];
          return { epoch, contexts: next, detached: without(held, token) };
        }
        if (contexts[token] === attachments && held.has(token) === detached)
          return previous;
        return {
          epoch,
          contexts: { ...contexts, [token]: attachments },
          detached: detached ? new Set([...held, token]) : without(held, token),
        };
      });
    },
    [identity, epoch],
  );
  const dispatch = useCallback<OwnedModelAppPorts["sendMessage"]>(
    (intent, isLive, signal) => {
      const live = () => !!scope && current.current.epoch === epoch && isLive();
      return live() ? sendMessage(intent, live, signal) : Promise.resolve(false);
    },
    [sendMessage, identity, epoch],
  );
  const registerMessageSource = useCallback<
    OwnedModelAppPorts["registerMessageSource"]
  >(
    (token, source, owner) => {
      if (
        !scope ||
        current.current.epoch !== epoch ||
        owner.projectId !== scope.projectId ||
        owner.hostId !== scope.hostId ||
        owner.workspaceId !== scope.workspaceId ||
        !source.isLive()
      )
        return () => {};
      const sources = current.current.sources;
      sources.set(token, source);
      return () => {
        if (sources.get(token) === source) sources.delete(token);
      };
    },
    [identity, epoch],
  );
  const prepareMessage = useCallback(
    async (
      intent: PluginMessageIntent,
      isCurrent: () => boolean,
    ): Promise<PluginMessageIntent | null> => {
      const source = current.current.sources.get(intent.instanceToken);
      const live = () =>
        !!scope &&
        current.current.epoch === epoch &&
        current.current.sources.get(intent.instanceToken) === source &&
        !!source?.isLive() &&
        isCurrent();
      if (
        !scope ||
        !source ||
        source.threadId !== intent.sourceThreadId ||
        !live()
      )
        return null;
      return prepareNewAppMessage(
        authFetch,
        {
          projectId: scope.projectId,
          hostId: scope.hostId,
          threadId: source.threadId,
          pluginWorkspace: { version: 1, workspaceId: scope.workspaceId },
        },
        source.serverId,
        intent,
        live,
      );
    },
    [identity, epoch, authFetch],
  );
  const value = useMemo(
    () => ({
      publishContext,
      sendMessage: dispatch,
      registerMessageSource,
      displayBehavior,
      observeLaunch,
      profile: launchProfile,
    }),
    [
      publishContext,
      dispatch,
      registerMessageSource,
      displayBehavior,
      observeLaunch,
      launchProfile,
    ],
  );
  const contexts =
    scope && contextEnabled && state.epoch === epoch ? state.contexts : {};
  return {
    value,
    prepareMessage,
    attachments: Object.values(contexts).flat(),
    // A detached App's context is shown, never sent.
    references: Object.keys(contexts).filter(
      (token) => !state.detached.has(token),
    ),
  };
}

function without(tokens: ReadonlySet<string>, token: string) {
  if (!tokens.has(token)) return tokens;
  const next = new Set(tokens);
  next.delete(token);
  return next;
}

/** The marker is only a handle. Its server endpoint rechecks every saved binding. */
export function OwnedModelApp({
  marker,
  renderProps,
  replay,
}: {
  marker: unknown;
  renderProps: MCPAppsRendererProps;
  replay?: boolean;
}) {
  const parsed = pluginModelAppSchema.safeParse(marker);
  if (!parsed.success) return <div role="alert">This App is unavailable.</div>;
  return (
    <ModelApp
      key={parsed.data.instanceToken}
      initialMarker={parsed.data}
      restoreOnMount={!!(replay && parsed.data.replay)}
      renderProps={renderProps}
    />
  );
}

async function replayModelApp(
  authFetch: AuthFetch,
  saved: PluginModelApp,
  signal: AbortSignal,
) {
  const { projectId, workspaceId, hostId, serverId, replay } = saved;
  const response = await authFetch("/api/web/apps/plugin-instances/model/replay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      pluginWorkspace: { version: 1, workspaceId },
      hostId,
      serverId,
      replay,
    }),
    signal,
  });
  if (!response.ok) throw new Error("App unavailable");
  const fresh = pluginModelAppSchema.parse(await response.json());
  if (
    fresh.instanceToken === saved.instanceToken ||
    fresh.projectId !== projectId ||
    fresh.workspaceId !== workspaceId ||
    fresh.hostId !== hostId ||
    fresh.serverId !== serverId
  )
    throw new Error("App unavailable");
  return fresh;
}

function ModelApp({
  initialMarker,
  restoreOnMount,
  renderProps,
}: {
  initialMarker: PluginModelApp;
  restoreOnMount: boolean;
  renderProps: MCPAppsRendererProps;
}) {
  // Same-chat hydration can mark an already live widget as restored.
  // Only a new mount should decide whether to mint a replay instance.
  const [{ initial, restore }] = useState({ initial: initialMarker, restore: restoreOnMount });
  const [opened, setOpened] = useState<{
    marker: PluginModelApp;
    handle: ThreadAppHandle;
    launch?: ExtensionLaunchObservation;
  }>();
  const marker = opened?.marker ?? initial;
  const handle = opened?.handle;
  const base = useWidgetHost();
  const services = useClientPageServices();
  const { authFetch, telemetry } = services;
  const currentPorts = useContext(ModelAppPortsContext);
  // A retained leaf keeps its original workspace admission. Changing chat or
  // account cannot rebind its publications or messages through a new provider.
  const ports = useRef(currentPorts).current;
  const files = useWorkspaceFileActions();
  const currentFiles = useRef(files);
  useLayoutEffect(() => { currentFiles.current = files; }, [files]);
  const [error, setError] = useState(false);
  const [approval, setApproval] = useState<{
    value: AppApproval;
    finish: (answer: boolean) => void;
  } | null>(null);
  const mounted = useRef(false);
  const [lifetime] = useState(() => new AbortController());
  const scope = useMemo(
    () => ({
      projectId: marker.projectId,
      hostId: marker.hostId,
      threadId: renderProps.chatSessionId ?? marker.workspaceId,
      pluginWorkspace: { version: 1 as const, workspaceId: marker.workspaceId },
    }),
    [
      marker.projectId,
      marker.hostId,
      marker.workspaceId,
      renderProps.chatSessionId,
    ],
  );
  // The thread can receive its chat ID after opening. The lease still
  // belongs to the original project and workspace.
  const [api] = useState(() =>
    createThreadAppApi(
      services,
      scope,
      "model/",
      () => ports?.canInvoke?.() ?? true,
      () => ports?.profile,
    ),
  );
  useEffect(() => {
    mounted.current = true;
    let owner = restore ? undefined : initial;
    let launch: ExtensionLaunchObservation | undefined;
    let cancelled = false;
    async function open() {
      if (restore) {
        // StrictMode tears down the first mount before this continuation.
        await Promise.resolve();
        if (cancelled) return;
        owner = await replayModelApp(authFetch, initial, lifetime.signal);
      }
      if (!owner || cancelled) return;
      launch = ports?.observeLaunch?.(owner.instanceToken);
      launch?.awaitingReadiness();
      const response = await authFetch("/api/web/apps/plugin-instances/model/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: initial.projectId,
          pluginWorkspace: { version: 1, workspaceId: initial.workspaceId },
          instanceToken: owner.instanceToken,
        }),
        signal: lifetime.signal,
      });
      const value = await response.json();
      if (!response.ok) {
        if (value?.code === "APPROVAL_DENIED" || value?.code === "PLUGIN_EXTENSION_DISABLED")
          launch?.exclude();
        throw new Error("App unavailable");
      }
      if (
        !value ||
        value.instanceToken !== owner.instanceToken ||
        typeof value.widgetContent?.html !== "string" ||
        typeof value.resourceUri !== "string"
      )
        throw new Error("App unavailable");
      if (!cancelled)
        setOpened({ marker: owner, handle: { ...value, serverId: owner.serverId }, launch });
    }
    void open().catch(() => {
      if (!cancelled) {
        launch?.fail("execution");
        setError(true);
      }
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) {
          launch?.exclude();
          lifetime.abort();
          if (!owner) return;
          void api
            .close(
              { instanceToken: owner.instanceToken } as ThreadAppHandle,
              new AbortController().signal,
            )
            .catch(() => {});
        }
      });
    };
  }, [api, initial, lifetime, ports, restore, authFetch]);
  const iconSources = useServerIconSources(marker.serverId);
  // Its fullscreen header, side-panel tab and context chip name the saved
  // server, never its raw id.
  const directory = usePluginIconDirectory();
  const byId = serverDisplayName(marker.serverId, directory);
  const serverName =
    byId !== "App"
      ? byId
      : serverDisplayName(renderProps.serverName, directory);
  const context = useAppContext(
    scope,
    handle ?? ({ instanceToken: marker.instanceToken } as ThreadAppHandle),
    "model/",
    // Chip presentation: the plugin (server) the App belongs to.
    {
      serverName,
      ...(iconSources.pluginIcons ? { icons: iconSources.pluginIcons } : {}),
      ...(iconSources.serverIcons
        ? { serverIcons: iconSources.serverIcons }
        : {}),
      toolName: renderProps.toolName,
    },
  );
  // A turn carries this App only while it has context: an App with nothing
  // attached (or one that is gone) never makes a send depend on it.
  const hasContext =
    !!handle?.contextEnabled && !error && context.snapshot.state != null;
  useEffect(() => {
    if (!handle) return;
    ports?.publishContext(
      marker.instanceToken,
      hasContext ? context.attachments : null,
      marker,
      { detached: context.detached },
    );
    return () => ports?.publishContext(marker.instanceToken, null, marker);
  }, [
    ports,
    handle,
    marker.instanceToken,
    context.attachments,
    hasContext,
    context.detached,
  ]);
  // Keep the lease while the App is on screen, as retained Apps do: an
  // expired model App refuses its calls, context and messages.
  useEffect(() => {
    if (!handle) return;
    const timer = setInterval(() => {
      if (lifetime.signal.aborted) return;
      void api.renew(handle, lifetime.signal).catch((reason: unknown) => {
        if (
          reason instanceof ThreadAppError &&
          (reason.code === "MODEL_APP_UNAVAILABLE" ||
            reason.code === "INSTANCE_UNAVAILABLE") &&
          mounted.current
        )
          setError(true);
      });
    }, MODEL_APP_RENEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [api, handle, lifetime]);
  useEffect(() => {
    if (!handle?.messageEnabled || !ports || ports.messagesEnabled === false)
      return;
    return ports.registerMessageSource(
      marker.instanceToken,
      {
        serverId: marker.serverId,
        threadId: scope.threadId,
        isLive: () => mounted.current && !lifetime.signal.aborted,
      },
      marker,
    );
  }, [
    handle?.messageEnabled,
    ports,
    marker.instanceToken,
    marker.serverId,
    marker.projectId,
    marker.hostId,
    marker.workspaceId,
    scope.threadId,
    lifetime,
  ]);
  const ownedHost = useMemo(() => {
    if (!handle) return null;
    const withContext = withAppContext(
      withModelAppResources(createThreadAppHost(base, handle, marker.serverId, "model", {
        projectId: scope.projectId,
        displayBehavior: ports?.displayBehavior,
        telemetry,
      }), base, handle, marker.serverId, api, lifetime.signal),
      base,
      handle,
      context,
    );
    const requireFiles = () => {
      const actions = currentFiles.current;
      if (!actions || actions.workspaceId !== marker.workspaceId ||
          actions.enabled === false || !actions.serverIds.includes(marker.serverId))
        throw new Error("File viewer unavailable");
      return actions;
    };
    // The admitted handle defines support. Availability is checked on each
    // request so a late workspace registration needs no bridge replacement.
    const withFiles = withLocalFileHost(withContext, {
          ...api,
          resolveLocalFile: (...args) => {
            requireFiles();
            return api.resolveLocalFile(...args);
          },
        }, handle, lifetime.signal,
          (entry) => requireFiles().open(marker.serverId, entry),
          async (entries, signal) => {
            const selected = await requireFiles().chooseViewer?.(entries, signal) ?? null;
            requireFiles();
            return selected;
          });
    return ports && ports.messagesEnabled !== false
      ? withAppMessages(withFiles, base, handle, {
          threadId: scope.threadId,
          isLive: () => mounted.current && !lifetime.signal.aborted,
          signal: lifetime.signal,
          send: ports.sendMessage,
          profile: ports.profile,
          telemetry,
        })
      : withFiles;
  }, [
    base,
    handle,
    marker.serverId,
    context.update,
    api,
    ports,
    scope.projectId,
    scope.threadId,
    lifetime,
    telemetry,
  ]);
  const negotiatedHost = useRef<WidgetHost | null>(null);
  // Replacing bridge services aborts outstanding requests, including a form
  // waiting in the native file picker. Negotiate once per mounted owner.
  if (ownedHost && !negotiatedHost.current)
    negotiatedHost.current = negotiateRetainedAppHost(ownedHost);
  // Context notifications change environment data, never owned bridge services.
  const host = useMemo(
    () => {
      if (!ownedHost || !negotiatedHost.current) return null;
      const current = withCurrentHostContext(negotiatedHost.current, ownedHost);
      return {
        ...current,
        environment: {
          ...current.environment,
          draftHostContext: {
            ...current.environment.draftHostContext,
            "openai/modelContext": context.snapshot.state,
          },
        },
      };
    },
    [ownedHost, context.snapshot],
  );
  const hostInputPending = useComposerForms(marker.workspaceId).length > 0;
  const composerForms = useComposerFormsApi();
  const queue = useRef(Promise.resolve());
  if (error)
    return (
      <div role="alert">
        This App is unavailable. Its server or permissions may have changed.
      </div>
    );
  if (!opened || !handle || !host) return <div role="status">Opening App…</div>;
  const { [PLUGIN_MODEL_APP_META]: _control, ...guestMetadata } =
    renderProps.toolResponseMetadata ?? {};
  return (
    <>
      <WidgetHostProvider value={host}>
        <MCPAppsRenderer
          {...renderProps}
          toolOutput={withoutModelAppControl(renderProps.toolOutput)}
          toolResponseMetadata={guestMetadata}
          appToolSourceLabel={`Model App: ${renderProps.toolName}`}
          hostInputPending={hostInputPending}
          serverId={marker.serverId}
          serverName={serverName}
          resourceUri={handle.resourceUri}
          toolMetadata={handle.toolMetadata}
          onInitialRenderOutcome={(outcome) => {
            if (outcome === "ready") opened.launch?.ready();
            else opened.launch?.fail("rendering");
            renderProps.onInitialRenderOutcome?.(outcome);
          }}
          onCallTool={(name, args, context) =>
            api.invoke(
              handle,
              context ? AbortSignal.any([lifetime.signal, context.signal]) : lifetime.signal,
              (value, signal) => {
                const answer = queue.current.then(
                  () =>
                    new Promise<boolean>((resolve) => {
                      if (signal.aborted) return resolve(false);
                      const finish = (approved: boolean) => {
                        signal.removeEventListener("abort", abort);
                        setApproval(null);
                        resolve(approved);
                      };
                      const abort = () => finish(false);
                      signal.addEventListener("abort", abort, { once: true });
                      setApproval({ value, finish });
                    }),
                );
                queue.current = answer.then(
                  () => undefined,
                  () => undefined,
                );
                return answer;
              },
              composerForms,
              { name, arguments: args },
              context?.onInputPending,
            )
          }
        />
      </WidgetHostProvider>
      <Dialog
        open={approval !== null}
        onOpenChange={(open) => {
          if (!open) approval?.finish(false);
        }}
      >
        <DialogContent>
          <DialogTitle>Allow {approval?.value.name}?</DialogTitle>
          <DialogDescription>
            This App wants to use a server tool.
          </DialogDescription>
          <div className="max-h-48 overflow-auto text-xs">
            <JsonEditor viewOnly value={approval?.value.params} height="auto" showLineNumbers={false} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => approval?.finish(false)}>
              Deny
            </Button>
            <Button onClick={() => approval?.finish(true)}>Allow</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
