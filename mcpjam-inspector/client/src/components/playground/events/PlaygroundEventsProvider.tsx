import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { getFunctionName } from "convex/server";
import {
  describeModeRefusal,
  subscribableModes,
  type EventsSupportHost,
} from "@mcpjam/sdk/browser";
import { usePlaygroundStateContext } from "@/components/ui-playground/hooks/use-playground-state";
import {
  useComparePaneStore,
  type ComparePaneOption,
} from "@/stores/compare-pane-store";
import { eventWatermark, useEventReturn } from "./event-return";
import { useEventSource, type Listener } from "./event-source";
import { eventServers, LIVE_EVENTS_UNAVAILABLE, readCatalog } from "./event-target";
export {
  PlaygroundEventsProvider,
  usePlaygroundEvents,
  usePlaygroundEventAgentTools,
} from "./event-runtimes";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  EVENT_SUBSCRIPTIONS_API,
  buildHostedEventDescriptor,
  createLocalEventSubscription,
  hostedSubscriptionRowToView,
  type HostedEventSubscriptionRow,
  resolveHostedEventsServerId,
} from "@/lib/apis/mcp-events-api";
import { logEventsFeedEntries } from "@/lib/events-traffic";
import type {
  EventDescriptorView,
  EventsListResponse,
  EventsSubscriptionView,
} from "@/shared/events-api";
import { useEventsHost } from "@/components/events/use-events-host";
import type { SubscribeFormValue } from "@/components/events/use-subscribe-form";
import { errorMessage, logicalIdOf } from "@/components/events/event-utils";
import { createEventDispatcher, type EventBinding } from "./event-dispatch";
import { eventAgent, useEventAgentBridge } from "./event-agent-bridge";
import { withArrival, withOutcome, type RecentEvent } from "./recent-events";

export interface PlaygroundEventBinding extends EventBinding {
  event: EventDescriptorView;
  subscription?: EventsSubscriptionView;
  /** The latest occurrences that reached this binding, newest first. */
  recentEvents?: RecentEvent[];
  /** Why the connection stopped, when no occurrence explains it. */
  notice?: string;
  /** A deliberate pause must survive recovery from a separate access error. */
  pausedInChat?: boolean;
  ownerScope: string;
  /** A short name the agent gave it (`mcpjam_subscribe_to_event`). */
  title?: string;
  /** Who connected it: the agent from the conversation, or the user. */
  createdBy?: "agent" | "user";
}
/** How `add` was reached. The agent subscribes from inside its own turn. */
export interface AddEventOptions {
  title?: string;
  fromAgent?: boolean;
  /**
   * The conversation that must own the new connection: the one an agent's
   * tool call came from. If another conversation is active by the time the
   * connection is created, it fails rather than attaching there.
   */
  agentScope?: string;
}
export interface ServerEventCatalog {
  liveDeliveryConfigured?: boolean;
  serverId?: string;
  serverName: string;
  catalog?: EventsListResponse;
  error?: string;
}

const CLIENT_LOADING =
  "Client settings are still loading. Try again in a moment.";
const CLIENT_CHANGED =
  "The client changed. Connect the event again for the selected client.";

export function useRuntime(
  projectId: string | null,
  activeHostId: string | null,
  activeHost: EventsSupportHost | null,
  featureEnabled: boolean,
  pane?: ComparePaneOption,
  authorize?: (binding: EventBinding) => Promise<boolean>,
  suspended = false,
  localProjectId: string | null = null,
) {
  const state = usePlaygroundStateContext();
  const paneId = pane?.paneId;
  const hosted = isHostedMode() || !!pane?.environmentId;
  const localScope = projectId ?? localProjectId;
  const effectiveProjectId = hosted ? projectId : localScope;
  const queryableProjectId = shouldQueryProjectId(projectId)
    ? projectId!.trim()
    : null;
  const servers = eventServers(state.servers, pane);
  const {
    feed,
    access: { data: access, error: accessError },
  } = useEventSource();
  const enabled = featureEnabled && (!hosted || !!access);
  // A chat's subscriptions, from the pane or the agent, are made as the
  // chat's client, so the backend checks the modes that client receives.
  const { choice } = useEventsHost({
    hosted,
    projectId: enabled ? projectId : null,
    activeHostId,
    activeHost,
    subscribeAsActiveClient: true,
  });
  // The client list can resolve before the selected client's full settings.
  const host =
    activeHostId !== null && !activeHost && !choice?.missing
      ? undefined
      : choice;
  const scope = JSON.stringify([
    effectiveProjectId,
    activeHostId,
    enabled,
    access?.scope,
    pane?.events?.conversationId ?? paneId,
    pane?.environmentId,
  ]);
  const [storedBindings, setBindings] = useState<PlaygroundEventBinding[]>([]);
  const agent = useEventAgentBridge((state) =>
    suspended ? null : paneId ? state.panes[paneId] : state.agent,
  );
  const catalogKey = JSON.stringify([
    effectiveProjectId, activeHostId, pane?.environmentId,
    pane?.events?.servers,
    pane?.events?.environmentServers,
    pane?.events?.unavailable,
    pane?.environmentOverrides,
  ]);
  const agentScope = agent?.scope;
  const setupKey = JSON.stringify([
    scope, agentScope, catalogKey, pane?.events?.revision, suspended,
  ]);
  const [catalogs, setCatalogs] = useState<ServerEventCatalog[]>([]);
  const [loading, setLoading] = useState(false);
  // A soft read: this list only refreshes the status of hosted connections.
  // When it fails, the Playground must stay open.
  const { data: rows, error: rowsError } = useSoftQuery<
    HostedEventSubscriptionRow[]
  >(
    getFunctionName(EVENT_SUBSCRIPTIONS_API.list),
    enabled && hosted && queryableProjectId
      ? { projectId: queryableProjectId }
      : "skip",
  );
  const bindings = storedBindings
    .filter((binding) => binding.ownerScope === scope && enabled)
    .map((binding) => {
      const row = rows?.find((item) => item._id === binding.subscriptionId);
      return row && row.generation >= (binding.subscription?.generation ?? 0)
        ? { ...binding, subscription: hostedSubscriptionRowToView(row) }
        : binding;
    });
  const createHosted = useMutation(EVENT_SUBSCRIPTIONS_API.create);
  const snapshot = { bindings, servers, scope, host, setupKey, catalogKey, paneId, suspended };
  const current = useRef(snapshot);
  current.current = snapshot;

  const currentHost = () => {
    const latest = current.current;
    if (latest.setupKey !== setupKey || latest.host?.missing)
      throw new Error(CLIENT_CHANGED);
    if (!latest.host) throw new Error(CLIENT_LOADING);
    return latest.host;
  };
  const alive = useRef(true);
  const lifecycle = useRef(0);
  const catalogRevision = useRef(0);
  const editRevisions = useRef(new Map<string, number>());
  const dispatcher = useRef<ReturnType<typeof createEventDispatcher> | null>(
    null,
  );
  if (!dispatcher.current)
    dispatcher.current = createEventDispatcher({
      binding: (id) =>
        current.current.bindings.find((binding) => binding.id === id),
      agent: () => current.current.suspended ? null : eventAgent(current.current.paneId),
      authorize,
      connected: (binding) => {
        const server = current.current.servers[binding.serverName];
        return (
          server?.connectionStatus === "connected" &&
          (!binding.serverId ||
            ("serverId" in server && server.serverId === binding.serverId))
        );
      },
      received: (id, entry) =>
        setBindings((previous) =>
          previous.map((binding) =>
            binding.id === id
              ? {
                  ...binding,
                  recentEvents: withArrival(binding.recentEvents, entry),
                  notice: undefined,
                }
              : binding,
          ),
        ),
      result: (id, entry, outcome) =>
        setBindings((previous) =>
          previous.map((binding) =>
            binding.id === id
              ? {
                  ...binding,
                  recentEvents: withOutcome(
                    binding.recentEvents,
                    entry,
                    outcome,
                  ),
                }
              : binding,
          ),
        ),
    });
  const updateSubscriptions = (
    subscriptions: EventsSubscriptionView[],
    snapshot = false,
  ) => {
    const update = (previous: PlaygroundEventBinding[]) =>
      previous.map((binding) => {
        const subscription = subscriptions.find(
          (row) => row.id === binding.subscriptionId,
        );
        return subscription
          ? { ...binding, subscription, logicalId: logicalIdOf(subscription) }
          : snapshot && binding.subscription
            ? {
                ...binding,
                enabled: false,
                notice:
                  "This event is disconnected. Select Connect event to add it again.",
              }
            : binding;
      });
    // A following feed frame can arrive before React renders this snapshot.
    current.current.bindings = update(current.current.bindings);
    setBindings(update);
  };
  const listener: Listener | null =
    enabled && !suspended && bindings.some((binding) => binding.subscription)
      ? {
          onSubscriptionsSnapshot: (rows) => updateSubscriptions(rows, true),
          onSubscription: (subscription) => updateSubscriptions([subscription]),
          onNewEntries: (entries) => {
            const own = entries.filter((entry) =>
              current.current.bindings.some(
                (binding) => binding.logicalId === entry.logicalSubscriptionId,
              ),
            );
            logEventsFeedEntries(own, {
              feed: hosted ? "hosted" : "local",
              resolveServer: (entry) => ({
                serverId:
                  current.current.bindings.find(
                    (binding) =>
                      binding.logicalId === entry.logicalSubscriptionId,
                  )?.serverName ?? "events",
              }),
            });
            for (const entry of own)
              for (const binding of current.current.bindings) {
                void dispatcher.current?.dispatch(binding.id, entry);
              }
          },
        }
      : null;

  useEffect(() => {
    alive.current = true;
    dispatcher.current?.activate();
    const unsubscribe = useEventAgentBridge.subscribe((state, previous) => {
      const id = current.current.paneId;
      const next = id ? state.panes[id] : state.agent;
      if (next && next !== (id ? previous.panes[id] : previous.agent))
        dispatcher.current?.drain();
    });
    // Bindings are foreground state only. The idempotent registry can return
    // shared subscriptions, so never remove them or create hosted trigger jobs.
    const stop = () => {
      alive.current = false;
      lifecycle.current += 1;
      dispatcher.current?.dispose();
    };
    const restore = () => {
      alive.current = true;
      dispatcher.current?.activate();
      setBindings((previous) =>
        previous.map((binding) => ({
          ...binding,
          enabled: false,
          notice: "Page restored. Resume to listen for new events.",
        })),
      );
    };
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", restore);
    return () => {
      unsubscribe();
      stop();
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  const loadCatalog = (name: string) => readCatalog(name, projectId, pane);

  const refresh = async () => {
    const revision = ++catalogRevision.current;
    const ownerScope = current.current.catalogKey;
    const generation = lifecycle.current;
    setLoading(true);
    const names = Object.keys(current.current.servers).filter(
      (name) => current.current.servers[name].connectionStatus === "connected",
    );
    const result = await Promise.all(names.map(loadCatalog));
    if (
      alive.current &&
      generation === lifecycle.current &&
      current.current.catalogKey === ownerScope &&
      catalogRevision.current === revision
    ) {
      setCatalogs(result);
      setLoading(false);
    }
  };

  // The agent's Events tools are offered for servers whose catalog is known
  // (`event-agent-tools.ts`), so keep it current as servers come and go.
  const connectedServers = Object.keys(servers)
    .filter((name) => servers[name].connectionStatus === "connected")
    .sort()
    .join("\n");
  const refreshCatalogs = useRef(refresh);
  refreshCatalogs.current = refresh;
  useEffect(() => {
    if (enabled && !suspended) void refreshCatalogs.current();
  }, [connectedServers, catalogKey, enabled, suspended]);

  const watermark = () => eventWatermark(hosted, effectiveProjectId);
  const returnKey = useEventReturn(
    effectiveProjectId, activeHostId, pane, scope, agentScope,
    enabled && !suspended && !!host && !host.missing &&
      !pane?.events?.unavailable && !agent?.blockedReason,
    hosted, setBindings,
  );

  /**
   * The one create path. Connect event, the agent's subscribe and the agent's
   * update with new triggers all reach the registry through here.
   */
  const createSubscription = async (
    server: ServerEventCatalog,
    event: EventDescriptorView,
    value: SubscribeFormValue,
    options: AddEventOptions,
  ) => {
    const ownerScope = scope;
    const generation = lifecycle.current;
    const targetAgent = eventAgent(paneId);
    if (!targetAgent)
      throw new Error("Open an agent conversation before connecting an event.");
    if (
      options.agentScope !== undefined &&
      targetAgent.scope !== options.agentScope
    )
      throw new Error(
        "The conversation changed before the watch was set up. Ask again in the conversation that should own it.",
      );
    // The agent subscribes from inside its own running turn, which is what
    // makes it "busy"; each event turn still checks the agent when it lands.
    if (targetAgent.blockedReason && !options.fromAgent)
      throw new Error(targetAgent.blockedReason);
    const assertOwner = () => {
      if (
        !alive.current ||
        generation !== lifecycle.current ||
        (paneId &&
          !options.fromAgent &&
          useComparePaneStore.getState().selectedPaneId !== paneId) ||
        current.current.setupKey !== setupKey ||
        eventAgent(paneId)?.scope !== targetAgent.scope
      )
        throw new Error(CLIENT_CHANGED);
    };
    const requireDelivery = () => {
      assertOwner();
      const client = currentHost();
      if (server.liveDeliveryConfigured === false)
        throw new Error(LIVE_EVENTS_UNAVAILABLE);
      if (
        current.current.servers[server.serverName]?.connectionStatus !==
        "connected"
      )
        throw new Error("Reconnect the server before connecting an event.");
      // A saved client can change modes without changing its ID during a feed read.
      const available = subscribableModes({
        host: null,
        hostModes: client.modes,
        eventModes: event.delivery,
        runtime: hosted ? "hosted" : "local",
      });
      const reason = describeModeRefusal(
        value.mode,
        available,
        client.name,
        client.harnessName,
      );
      if (reason) throw new Error(reason);
      return client;
    };
    requireDelivery();
    const afterSeq = await watermark();
    let subscription: EventsSubscriptionView;
    let resumed = false;
    if (hosted) {
      const serverId = pane?.environmentId
        ? pane.events?.environmentServers?.find(
            (item) =>
              item.name === server.serverName &&
              item.serverId === server.serverId &&
              item.source !== "plugin",
          )?.serverId
        : resolveHostedEventsServerId(server.serverName);
      if (!queryableProjectId || !serverId)
        throw new Error(
          "Save the server in this project before connecting an event.",
        );
      const descriptor = await buildHostedEventDescriptor(event);
      const client = requireDelivery();
      const row = await createHosted({
        projectId: queryableProjectId,
        ...(pane?.environmentId ? { environmentId: pane.environmentId } : {}),
        serverId,
        eventName: event.name,
        arguments: value.arguments,
        mode: value.mode,
        hostId: client.id,
        locality: "hosted",
        protocolVersion: server.catalog?.protocolVersion,
        descriptor,
      }).catch((error: unknown) => {
        throw new Error(
          errorMessage(
            error,
            `Couldn't subscribe to ${event.name}. Try again.`,
          ),
        );
      });
      resumed = row.resumed === true;
      subscription = hostedSubscriptionRowToView(row);
      feed.refreshToken();
    } else {
      const client = requireDelivery();
      subscription = await createLocalEventSubscription({
        ...(localScope ? { projectId: localScope } : {}),
        serverId: server.serverName,
        eventName: event.name,
        arguments: value.arguments,
        mode: value.mode,
        host:
          client.id === null
            ? null
            : {
                id: client.id,
                name: client.name,
                eventDeliveryModes: client.modes,
              },
        ...(value.receiver ? { receiver: value.receiver } : {}),
        ...(value.maxAgeMs !== undefined ? { maxAgeMs: value.maxAgeMs } : {}),
        ...(value.ttlMs !== undefined ? { ttlMs: value.ttlMs } : {}),
        ...(value.insecureLocalReceiver
          ? { overrides: ["insecure-local-receiver"] }
          : {}),
      });
    }
    // A disconnect after creation should still leave the connection visible.
    assertOwner();
    return { subscription, afterSeq, targetAgent, ownerScope, resumed };
  };
  /**
   * Whether this conversation already connects the subscription. Another
   * conversation may connect the same server subscription with its own
   * instructions: connections are per conversation.
   */
  const findConnection = (
    subscriptionId: string,
    agentScope: string,
    except?: string,
  ) =>
    current.current.bindings.find(
      (binding) =>
        binding.subscriptionId === subscriptionId &&
        binding.agentScope === agentScope &&
        binding.id !== except,
    );
  const add = async (
    server: ServerEventCatalog,
    event: EventDescriptorView,
    value: SubscribeFormValue,
    instructions: string,
    options: AddEventOptions = {},
  ): Promise<PlaygroundEventBinding> => {
    const { subscription, afterSeq, targetAgent, ownerScope, resumed } =
      await createSubscription(server, event, value, options);
    const existing = findConnection(subscription.id, targetAgent.scope);
    if (existing && resumed) {
      dispatcher.current?.invalidate(existing.id);
      const refreshed = {
        ...existing,
        subscription,
        instructions,
        afterSeq,
        enabled: !existing.pausedInChat,
        notice: undefined,
      };
      const update = (bindings: PlaygroundEventBinding[]) =>
        bindings.map((item) => item.id === existing.id ? refreshed : item);
      current.current.bindings = update(current.current.bindings);
      setBindings(update);
      return refreshed;
    }
    if (existing)
      throw new Error(
        "This event is already connected. Use Edit instructions to change what the agent should do.",
      );
    const binding: PlaygroundEventBinding = {
      id: crypto.randomUUID(),
      subscriptionId: subscription.id,
      logicalId: logicalIdOf(subscription),
      serverName: server.serverName,
      serverId: server.serverId,
      eventName: event.name,
      instructions,
      event,
      subscription,
      enabled: true,
      afterSeq,
      agentScope: targetAgent.scope,
      ownerScope,
      createdBy: options.fromAgent ? "agent" : "user",
      ...(options.title ? { title: options.title } : {}),
    };
    // Readable by the next agent tool call before React renders it.
    current.current.bindings = [...current.current.bindings, binding];
    setBindings((previous) => [...previous, binding]);
    return binding;
  };
  /**
   * Move a connection to another event or other arguments, keeping its id,
   * title, instructions and pause state: the agent's update with new triggers
   * (a new trip). The old registry subscription stays, as on Disconnect: it
   * may be shared.
   */
  const retarget = async (
    id: string,
    server: ServerEventCatalog,
    event: EventDescriptorView,
    value: SubscribeFormValue,
    options: Pick<AddEventOptions, "agentScope"> = {},
  ): Promise<PlaygroundEventBinding> => {
    if (!current.current.bindings.some((binding) => binding.id === id))
      throw new Error(
        "This event subscription was removed. Subscribe again from the Events tab.",
      );
    const { subscription, afterSeq, targetAgent } = await createSubscription(
      server,
      event,
      value,
      { fromAgent: true, ...options },
    );
    if (findConnection(subscription.id, targetAgent.scope, id))
      throw new Error(
        "Another subscription already watches this event with these arguments.",
      );
    dispatcher.current?.invalidate(id);
    const move = (binding: PlaygroundEventBinding): PlaygroundEventBinding =>
      binding.id === id
        ? {
            ...binding,
            subscriptionId: subscription.id,
            logicalId: logicalIdOf(subscription),
            serverName: server.serverName,
            serverId: server.serverId,
            eventName: event.name,
            event,
            subscription,
            afterSeq,
            agentScope: targetAgent.scope,
          }
        : binding;
    current.current.bindings = current.current.bindings.map(move);
    setBindings((previous) => previous.map(move));
    const moved = current.current.bindings.find((binding) => binding.id === id);
    if (!moved)
      throw new Error(
        "This event subscription was removed. Subscribe again from the Events tab.",
      );
    return moved;
  };
  const addTest = (
    server: ServerEventCatalog,
    event: EventDescriptorView,
    instructions: string,
  ) => {
    const target = eventAgent(paneId);
    if (paneId && useComparePaneStore.getState().selectedPaneId !== paneId)
      throw new Error(CLIENT_CHANGED);
    if (
      !target ||
      current.current.servers[server.serverName]?.connectionStatus !==
        "connected"
    )
      throw new Error(
        "Select an agent and reconnect the server before connecting a test event.",
      );
    if (target.blockedReason) throw new Error(target.blockedReason);
    currentHost();
    const live = current.current.servers[server.serverName];
    if (server.serverId && (!("serverId" in live) || live.serverId !== server.serverId))
      throw new Error("The server changed. Reload events and try again.");
    const id = crypto.randomUUID();
    setBindings((previous) => [
      ...previous,
      {
        id,
        subscriptionId: id,
        logicalId: id,
        serverName: server.serverName,
        serverId: server.serverId,
        eventName: event.name,
        event,
        instructions,
        enabled: true,
        afterSeq: 0,
        agentScope: target.scope,
        ownerScope: scope,
        createdBy: "user",
      },
    ]);
  };

  /**
   * Apply an edit. Resolves false when it was dropped: a newer edit of the same
   * connection, a changed client or project, or (with `expectedScope`) another
   * conversation than the one that asked.
   */
  const edit = async (
    id: string,
    fields: Partial<
      Pick<PlaygroundEventBinding, "enabled" | "instructions" | "title">
    >,
    expectedScope?: string,
  ): Promise<boolean> => {
    dispatcher.current?.invalidate(id);
    const target = eventAgent(paneId)?.scope;
    if (expectedScope !== undefined && target !== expectedScope) return false;
    const ownerScope = current.current.scope;
    const generation = lifecycle.current;
    const revision = (editRevisions.current.get(id) ?? 0) + 1;
    editRevisions.current.set(id, revision);
    const afterSeq =
      fields.enabled === true &&
      current.current.bindings.find((binding) => binding.id === id)
        ?.subscription
        ? await watermark()
        : fields.enabled === true
          ? 0
          : undefined;
    if (
      !alive.current ||
      generation !== lifecycle.current ||
      current.current.scope !== ownerScope ||
      eventAgent(paneId)?.scope !== target ||
      editRevisions.current.get(id) !== revision
    )
      return false;
    const apply = (previous: PlaygroundEventBinding[]) =>
      previous.map((binding) =>
        binding.id === id
          ? {
              ...binding,
              ...fields,
              ...(fields.enabled !== undefined ? { pausedInChat: !fields.enabled } : {}),
              ...(afterSeq !== undefined
                ? {
                    afterSeq,
                    notice: undefined,
                    agentScope: eventAgent(paneId)?.scope ?? binding.agentScope,
                  }
                : {}),
            }
          : binding,
      );
    // The live collection first, as add and retarget do, so a read before the
    // next render sees the edit.
    current.current.bindings = apply(current.current.bindings);
    setBindings(apply);
    return true;
  };
  const remove = (id: string) => {
    dispatcher.current?.invalidate(id);
    const drop = (previous: PlaygroundEventBinding[]) =>
      previous.filter((binding) => binding.id !== id);
    current.current.bindings = drop(current.current.bindings);
    setBindings(drop);
  };
  const trigger = async (
    binding: PlaygroundEventBinding,
    data: Record<string, unknown>,
  ) => {
    const entry = {
      seq: Date.now(),
      kind: "event",
      origin: "simulation" as const,
      namespace: "playground-test",
      logicalSubscriptionId: binding.logicalId,
      eventId: crypto.randomUUID(),
      name: binding.eventName,
      timestamp: new Date().toISOString(),
      data,
      receivedAt: Date.now(),
    };
    // A local test never enters a shared inbox or fires a saved background rule.
    return dispatcher.current?.dispatch(binding.id, entry, true) ?? false;
  };
  return {
    returnKey,
    targetId: JSON.stringify(pane?.environmentId ? [null, pane.environmentId] : [activeHostId, null]),
    projectId,
    localProjectId: localScope,
    host,
    hosted,
    bindings,
    catalogs: host
      ? catalogs.filter(
          (entry) =>
            servers[entry.serverName]?.connectionStatus === "connected",
        )
      : [],
    loading: loading || !host,
    refresh,
    loadCatalog: async (serverName: string): Promise<ServerEventCatalog> => {
      if (!host) return { serverName, error: CLIENT_LOADING };
      const entry = await loadCatalog(serverName);
      if (current.current.setupKey !== setupKey)
        return { serverName, error: CLIENT_CHANGED };
      return current.current.host
        ? entry
        : { serverName, error: CLIENT_LOADING };
    },
    add,
    retarget,
    /** The live connections, ahead of the next render. */
    liveBindings: () => current.current.bindings,
    listener,
    addTest,
    edit,
    remove,
    trigger,
    feed,
    enabled,
    visible: enabled || !!accessError || (!!pane && featureEnabled),
    accessScope: access?.scope,
    subscriptionStatusUnavailable: !!(rowsError || accessError),
    servers,
    draftKey: paneId ? scope : JSON.stringify([scope, agentScope]),
    agentScope,
    pane,
    unavailable:
      suspended ? "Return to the live chat to connect events."
      : hosted && accessError ? "Couldn’t check access to events. Reload Playground and try again."
      : hosted && (!projectId || access === null) ? "You don’t have access to events in this project. Ask a project admin for access."
      : hosted && access === undefined ? "Checking access to events…"
      : pane && (pane.events?.unavailable || !pane.events || !agent)
        ? "This pane is unavailable. Check its server settings."
        : null,
    agentBlockedReason:
      agent?.blockedReason ??
      (!agent ? "Select an agent to connect this event." : null),
  };
}
