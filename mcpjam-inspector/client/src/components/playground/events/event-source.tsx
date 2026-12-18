import { createContext, useContext, type ReactNode } from "react";
import {
  useEventsFeed,
  type EventsFeed,
  type UseEventsFeedOptions,
} from "@/components/events/use-events-feed";
import { useEventsAccess } from "@/hooks/use-events-access";

export type Listener = Pick<
  UseEventsFeedOptions,
  "onNewEntries" | "onSubscription" | "onSubscriptionsSnapshot"
>;
type Source = {
  feed: EventsFeed;
  access: ReturnType<typeof useEventsAccess>;
};
const SourceContext = createContext<Source | null>(null);

/** Share a stream across panes, but never mix a local project with its managed inbox. */
export function EventSourceProvider({
  hosted,
  projectId,
  enabled,
  children,
  listeners,
  listening,
}: {
  listeners: () => Listener[];
  listening: boolean;
  hosted: boolean;
  projectId: string | null;
  enabled: boolean;
  children: ReactNode;
}) {
  const access = useEventsAccess(enabled && hosted ? projectId : null);
  const feed = useEventsFeed({
    hosted,
    projectId,
    accessScope: access.data?.scope,
    enabled: enabled && listening && (!hosted || !!access.data),
    onSubscriptionsSnapshot: (rows) =>
      listeners().forEach((l) => l.onSubscriptionsSnapshot?.(rows)),
    onSubscription: (row) =>
      listeners().forEach((l) => l.onSubscription?.(row)),
    onNewEntries: (entries) =>
      listeners().forEach((l) => l.onNewEntries?.(entries)),
  });
  return (
    <SourceContext.Provider
      key={JSON.stringify([enabled, projectId, access.data?.scope])}
      value={{ feed, access }}
    >
      {children}
    </SourceContext.Provider>
  );
}

export function useEventSource() {
  const source = useContext(SourceContext);
  if (!source)
    throw new Error(
      "Wrap the Playground in EventSourceProvider before calling useEventSource.",
    );
  return source;
}
