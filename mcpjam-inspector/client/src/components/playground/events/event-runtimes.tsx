import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createStore, useStore } from "zustand";
import { useConvex } from "convex/react";
import type { EventsSupportHost } from "@mcpjam/sdk/browser";
import { useEventsEnabledState } from "@/hooks/useEventsEnabled";
import { isHostedMode } from "@/lib/apis/mode-client";
import { EVENT_SUBSCRIPTIONS_API } from "@/lib/apis/mcp-events-api";
import {
  useComparePaneStore,
  type ComparePaneOption,
} from "@/stores/compare-pane-store";
import { useRuntime } from "./PlaygroundEventsProvider";
import { EventSourceProvider } from "./event-source";
import { createEventAgentToolExecutor } from "./event-agent-tools";
import { chatOffersEventAgentTools } from "./agent-tools-gate";
import { EventLeaveGuard, EventSwitch, hasResponses, useForgetClosedPanes, useConfirmEventSwitch } from "./event-return";
import { eventAgent } from "./event-agent-bridge";

type Runtime = ReturnType<typeof useRuntime>;
const createRuntimes = () =>
  createStore<Record<string, Runtime | undefined>>(() => ({}));
const empty = createRuntimes();
const Context = createContext(empty);

type Target = {
  /** The Convex project (hosted registry, viewer tokens, access, triggers). */
  projectId: string | null;
  /** The app's own project id, for a local project without a Convex one. */
  localProjectId?: string | null;
  hostId: string | null;
  host: EventsSupportHost | null;
};

/** Publish only to the rail. Reading a runtime from a chat tool must never re-render that chat. */
function Publisher({
  projectId,
  localProjectId,
  hostId,
  host,
  enabled,
  pane,
  authorize,
  suspended,
}: Target & {
  suspended: boolean;
  enabled: boolean;
  pane?: ComparePaneOption;
  authorize?: Parameters<typeof useRuntime>[5];
}) {
  const store = useContext(Context);
  const key = pane?.paneId ?? "";
  const runtime = useRuntime(
    projectId,
    hostId,
    host,
    enabled,
    pane,
    authorize,
    suspended,
    localProjectId ?? null,
  );
  useLayoutEffect(() => {
    store.setState({ [key]: runtime });
  });
  useLayoutEffect(
    () => () => {
      store.setState((state) => {
        const next = { ...state };
        delete next[key];
        return next;
      }, true);
    },
    [store, key],
  );
  return null;
}

function ManagedPublisher(props: React.ComponentProps<typeof Publisher>) {
  const convex = useConvex();
  return (
    <Publisher
      {...props}
      authorize={async (binding) => {
        const row = await convex.query(EVENT_SUBSCRIPTIONS_API.get, {
          subscriptionId: binding.subscriptionId,
          forDelivery: true,
        });
        return (
          !!row &&
          row.logicalId === binding.logicalId &&
          row.projectId === props.projectId &&
          (row.hostId ?? null) === props.hostId &&
          (row.environmentId ?? null) === (props.pane?.environmentId ?? null) &&
          (!binding.serverId || binding.serverId === row.binding?.serverId)
        );
      }}
    />
  );
}

export function PlaygroundEventsProvider({
  children,
  ...target
}: Target & { children: ReactNode }) {
  const enabled = useEventsEnabledState() === true;
  const panes = useComparePaneStore((state) => state.eventPanes);
  const replaying = useComparePaneStore((state) => state.replaying);
  const hideSingle = replaying || panes.length > 0;
  const localScope = target.projectId ?? target.localProjectId ?? null;
  const lastSingle = useRef(target);
  const lastPanes = useRef(panes);
  const forgetClosed = useForgetClosedPanes();
  useLayoutEffect(() => {
    if (!hideSingle) lastSingle.current = target;
    forgetClosed(localScope, lastPanes.current, panes);
    lastPanes.current = panes;
  });
  const singleTarget = hideSingle ? lastSingle.current : target;
  const [store] = useState(createRuntimes);
  const { actions, dialog } = useConfirmEventSwitch(store.getState, localScope);
  const active = useStore(store, (state) => Object.values(state).some(hasResponses));
  const paused = useStore(store, (state) => Object.values(state).some((r) => r?.listener && r.bindings.some((b) => b.pausedInChat)));
  const hosted = isHostedMode();
  const local = hosted ? [] : panes.filter((pane) => !pane.environmentId);
  const managed = hosted ? panes : panes.filter((pane) => pane.environmentId);
  const listeningLocal = useStore(store, (state) =>
    Object.values(state).some((r) => r?.listener && !r.hosted),
  );
  const listeningHosted = useStore(store, (state) =>
    Object.values(state).some((r) => r?.listener && r.hosted),
  );
  const group = (members: ComparePaneOption[], managedFeed: boolean) => {
    const single = managedFeed === hosted;
    const Publish = managedFeed ? ManagedPublisher : Publisher;
    const feedProjectId = managedFeed ? target.projectId : localScope;
    if (!members.length && !single) return null;
    return (
      <EventSourceProvider
        key={String(managedFeed)}
        listening={managedFeed ? listeningHosted : listeningLocal}
        listeners={() =>
          Object.values(store.getState()).flatMap((runtime) =>
            runtime?.listener && runtime.hosted === managedFeed
              ? [runtime.listener]
              : [],
          )
        }
        hosted={managedFeed}
        projectId={feedProjectId}
        enabled={enabled}
      >
        {single && (
          <Publish key={singleTarget.hostId} {...singleTarget} enabled={enabled} suspended={hideSingle} />
        )}
        {members.map((pane) => (
          <Publish
            key={JSON.stringify([
              feedProjectId,
              pane.events?.conversationId ?? pane.paneId,
              pane.hostId,
              pane.environmentId,
            ])}
            pane={pane}
            projectId={target.projectId}
            localProjectId={target.localProjectId}
            enabled={enabled}
            hostId={pane.hostId}
            host={pane.events?.client ?? null}
            suspended={replaying}
          />
        ))}
      </EventSourceProvider>
    );
  };
  return (
    <Context.Provider value={store}>
      {group(local, false)}
      {group(managed, true)}
      {dialog}
      {(active || paused) && <EventLeaveGuard active={active} get={store.getState} />}
      <EventSwitch.Provider value={actions}>{children}</EventSwitch.Provider>
    </Context.Provider>
  );
}

export function usePlaygroundEvents() {
  const store = useContext(Context);
  const selected = useComparePaneStore((state) => state.selectedPaneId);
  const runtime = useStore(store, (state) => state[selected ?? ""]);
  return runtime?.visible ? runtime : null;
}

export function usePlaygroundEventAgentTools(paneId?: string) {
  const store = useContext(Context);
  return useMemo(() => {
    if (store === empty) return null;
    const current = () => store.getState()[paneId ?? ""];
    return createEventAgentToolExecutor(
      () => {
        const runtime = current();
        if (!runtime?.enabled || runtime.unavailable) return null;
        if (
          paneId &&
          (!eventAgent(paneId) ||
            !chatOffersEventAgentTools({
              config: runtime.pane?.events?.client ?? null,
              configUnresolved: !runtime.host,
              study: false,
              hosted: runtime.hosted,
            }))
        )
          return null;
        return { ...runtime, bindings: runtime.liveBindings() };
      },
      paneId
        ? () => ({
            agentScope: eventAgent(paneId)?.scope,
            selectedServers: Object.keys(current()?.servers ?? {}),
          })
        : undefined,
    );
  }, [store, paneId]);
}
