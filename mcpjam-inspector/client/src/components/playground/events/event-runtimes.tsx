import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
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
import { eventAgent } from "./event-agent-bridge";

type Runtime = ReturnType<typeof useRuntime>;
const createRuntimes = () =>
  createStore<Record<string, Runtime | undefined>>(() => ({}));
const empty = createRuntimes();
const Context = createContext(empty);

type Target = {
  projectId: string | null;
  hostId: string | null;
  host: EventsSupportHost | null;
};

/** Publish only to the rail. Reading a runtime from a chat tool must never re-render that chat. */
function Publisher({
  projectId,
  hostId,
  host,
  enabled,
  pane,
  authorize,
}: Target & {
  enabled: boolean;
  pane?: ComparePaneOption;
  authorize?: Parameters<typeof useRuntime>[5];
}) {
  const store = useContext(Context);
  const key = pane?.paneId ?? "";
  const runtime = useRuntime(projectId, hostId, host, enabled, pane, authorize);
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

function ComparePublisher({
  pane,
  projectId,
  enabled,
  hosted,
}: {
  pane: ComparePaneOption;
  projectId: string | null;
  enabled: boolean;
  hosted: boolean;
}) {
  const convex = useConvex();
  return (
    <Publisher
      projectId={projectId}
      hostId={pane.hostId}
      host={pane.events?.client ?? null}
      pane={pane}
      enabled={enabled}
      authorize={
        hosted
          ? async (binding) => {
              const row = await convex.query(EVENT_SUBSCRIPTIONS_API.get, {
                subscriptionId: binding.subscriptionId,
                forDelivery: true,
              });
              return (
                !!row &&
                row.logicalId === binding.logicalId &&
                row.projectId === projectId &&
                (row.hostId ?? null) === pane.hostId &&
                (row.environmentId ?? null) === pane.environmentId
              );
            }
          : undefined
      }
    />
  );
}

export function PlaygroundEventsProvider({
  children,
  ...target
}: Target & { children: ReactNode }) {
  const enabled = useEventsEnabledState() === true;
  const panes = useComparePaneStore((state) => state.panes);
  const [store] = useState(createRuntimes);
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
    const single = panes.length === 0 && managedFeed === hosted;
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
        projectId={target.projectId}
        enabled={enabled}
      >
        {single && (
          <Publisher key={target.hostId} {...target} enabled={enabled} />
        )}
        {members.map((pane) => (
          <ComparePublisher
            key={JSON.stringify([
              target.projectId,
              pane.paneId,
              pane.hostId,
              pane.environmentId,
            ])}
            pane={pane}
            projectId={target.projectId}
            enabled={enabled}
            hosted={managedFeed}
          />
        ))}
      </EventSourceProvider>
    );
  };
  return (
    <Context.Provider value={store}>
      {group(local, false)}
      {group(managed, true)}
      {children}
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
