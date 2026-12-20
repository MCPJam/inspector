import {
  fetchLocalEventsFeed,
  fetchEventsViewerToken,
  fetchHostedEventsFeed,
} from "@/lib/apis/mcp-events-api";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { EventPauseDialog } from "./EventPauseDialog";
import type { ComparePaneTarget } from "@/lib/compare-panes";
import type { ComparePaneOption } from "@/stores/compare-pane-store";
import type {
  PlaygroundEventBinding as Binding,
  useRuntime,
} from "./PlaygroundEventsProvider";
import { eventAgent } from "./event-agent-bridge";

type Runtime = ReturnType<typeof useRuntime>;
type Saved = { project: string | null; pane: string; connections: Binding[] };
type Session = Map<string, Saved>;
const Memory = createContext<Session | null>(null);

// Above the route, below the account boundary. Never persist instructions to disk.
export function EventReturnSession({
  actor,
  children,
}: {
  actor: string | null;
  children: ReactNode;
}) {
  const session = useMemo(() => new Map<string, Saved>(), [actor]);
  return <Memory.Provider value={session}>{children}</Memory.Provider>;
}

function key(
  project: string | null,
  host: string | null,
  pane?: ComparePaneOption,
) {
  return JSON.stringify([project, pane?.paneId, host, pane?.environmentId]);
}

function active(binding: Binding) {
  const sub = binding.subscription;
  return (
    binding.enabled &&
    !binding.pausedInChat &&
    sub?.desiredState === "active" &&
    (sub.observedState === "active" || sub.observedState === "pending")
  );
}

export function hasResponses(runtime?: Runtime) {
  return !!runtime?.listener && runtime.bindings.some(active);
}

function remember(session: Session, runtime: Runtime) {
  if (!runtime.listener) return;
  const connections = runtime
    .liveBindings()
    .filter((b) => b.subscription && (active(b) || b.pausedInChat))
    .map(({ recentEvents, ...binding }) => binding);
  if (!connections.length) return;
  session.set(runtime.returnKey, {
    project: runtime.projectId,
    pane: runtime.pane?.paneId ?? "",
    connections,
  });
}

type Switch = (
  paneId: string,
  next: ComparePaneTarget,
  to: string,
  apply: (withEvents: boolean) => void,
) => void;
export const EventSwitch = createContext<Switch>((_pane, _target, _to, apply) =>
  apply(false),
);
export function useEventSwitch() {
  return useContext(EventSwitch);
}

export function useForgetClosedPanes() {
  const session = useContext(Memory);
  return (
    project: string | null,
    previous: ComparePaneOption[],
    panes: ComparePaneOption[],
  ) => {
    if (!session || previous === panes) return;
    for (const old of previous) {
      if (panes.some((p) => p.paneId === old.paneId)) continue;
      for (const [id, saved] of session) {
        if (saved.project === project && saved.pane === old.paneId)
          session.delete(id);
      }
    }
  };
}

export function useConfirmEventSwitch(
  get: () => Record<string, Runtime | undefined>,
) {
  const session = useContext(Memory);
  const [pending, setPending] = useState<{
    from: string;
    to: string;
    compare: boolean;
    proceed: () => void;
  } | null>(null);
  const confirmSwitch = useMemo<Switch>(
    () => (paneId, target, to, apply) => {
      const runtime = get()[paneId];
      if (!session || !runtime) return apply(false);
      const next =
        target.kind === "host"
          ? [target.hostId, null]
          : [null, target.environmentId];
      if (runtime.targetId === JSON.stringify(next)) return apply(false);
      const proceed = () => {
        // Events may arrive or the chat may change while the dialog is open.
        const live = get()[paneId];
        if (
          !live ||
          live.returnKey !== runtime.returnKey ||
          live.agentScope !== runtime.agentScope
        )
          return;
        const withEvents =
          hasResponses(live) ||
          (target.kind === "host" &&
            session.has(key(live.projectId, target.hostId, live.pane)));
        remember(session, live);
        apply(withEvents);
      };
      if (!hasResponses(runtime)) return proceed();
      setPending({
        from: runtime.pane?.label ?? runtime.host?.name ?? "this client",
        to,
        compare: !!runtime.pane,
        proceed,
      });
    },
    [get, session],
  );
  return {
    confirmSwitch,
    dialog: pending && (
      <EventPauseDialog
        change={pending}
        compare={pending.compare}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          setPending(null);
          pending.proceed();
        }}
      />
    ),
  };
}

export function EventLeaveGuard({
  get,
  active,
}: {
  get: () => Record<string, Runtime | undefined>;
  active: boolean;
}) {
  const session = useContext(Memory);
  return session && active ? (
    <Guard
      compare={Object.values(get()).some((runtime) => !!runtime?.pane)}
      save={() => {
        for (const runtime of Object.values(get()))
          if (runtime) remember(session, runtime);
      }}
    />
  ) : null;
}

function Guard({ save, compare }: { save: () => void; compare: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname,
  );
  useBeforeUnload((event) => {
    event.preventDefault();
    event.returnValue = "";
  });
  if (blocker.state !== "blocked") return null;
  return (
    <EventPauseDialog
      compare={compare}
      onCancel={blocker.reset}
      onConfirm={() => {
        save();
        blocker.proceed();
      }}
    />
  );
}

export function useEventReturn(
  project: string | null,
  host: string | null,
  pane: ComparePaneOption | undefined,
  scope: string,
  agentScope: string | undefined,
  ready: boolean,
  hosted: boolean,
  setBindings: Dispatch<SetStateAction<Binding[]>>,
) {
  const session = useContext(Memory);
  const id = key(project, host, pane);
  const paneId = pane?.paneId;
  useEffect(() => {
    if (!agentScope) return;
    // Keep ordinary chat resets separate from a confirmed return to a client.
    setBindings((previous) => {
      if (
        !previous.some(
          (b) => b.agentScope !== agentScope && (paneId || b.enabled),
        )
      )
        return previous;
      if (paneId) return previous.filter((b) => b.agentScope === agentScope);
      return previous.map((b) =>
        b.enabled && b.agentScope !== agentScope
          ? {
              ...b,
              enabled: false,
              notice:
                "Agent or conversation changed. Resume to connect this event here.",
            }
          : b,
      );
    });
    const saved = session?.get(id);
    if (!session || !saved || !ready) return;
    let stale = false;
    const apply = (afterSeq: number | null) => {
      if (
        stale ||
        eventAgent(paneId)?.scope !== agentScope ||
        session.get(id) !== saved
      )
        return;
      session.delete(id);
      setBindings((existing) => [
        ...existing,
        ...saved.connections
          .filter(
            (b) =>
              !existing.some(
                (item) => item.subscriptionId === b.subscriptionId,
              ),
          )
          .map((b) => ({
            ...b,
            ownerScope: scope,
            agentScope,
            enabled: afterSeq !== null && !b.pausedInChat,
            afterSeq: afterSeq ?? b.afterSeq,
            notice:
              afterSeq === null
                ? "Couldn’t resume event responses. Select Resume to try again."
                : undefined,
          })),
      ]);
    };
    void eventWatermark(hosted, project).then(apply, () => apply(null));
    return () => {
      stale = true;
    };
  }, [
    session,
    id,
    ready,
    scope,
    agentScope,
    paneId,
    hosted,
    project,
    setBindings,
  ]);
  return id;
}

export async function eventWatermark(
  hosted: boolean,
  projectId: string | null,
) {
  const token =
    hosted && projectId ? await fetchEventsViewerToken(projectId) : null;
  let after = 0;
  for (let page = 0; page < 100; page += 1) {
    const result = token
      ? await fetchHostedEventsFeed({ ...token, after })
      : await fetchLocalEventsFeed(after, projectId);
    if (result.nextAfter <= after) return after;
    after = result.nextAfter;
    if (result.entries.length === 0) return after;
  }
  throw new Error("The event feed is busy. Wait a moment and try again.");
}
