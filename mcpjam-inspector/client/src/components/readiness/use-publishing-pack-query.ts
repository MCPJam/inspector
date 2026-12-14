import { useMemo, useSyncExternalStore } from "react";

type QueryResult<T> = { data: T | null; error: string; loading: boolean };

/** A request belongs to the scoped pack view that subscribed to it. Ignore late responses after a scope change. */
export function usePublishingPackQuery<T>(
  read: ((signal: AbortSignal) => Promise<T>) | null,
  refreshKey?: string | number,
) {
  const store = useMemo(() => {
    let snapshot: QueryResult<T> = {
      data: null,
      error: "",
      loading: Boolean(read),
    };
    let controller: AbortController | undefined;
    const listeners = new Set<() => void>();
    const publish = (next: QueryResult<T>) => {
      snapshot = next;
      for (const listener of listeners) listener();
    };
    const replace = (data: T) => publish({ data, error: "", loading: false });
    return {
      refreshKey,
      snapshot: () => snapshot,
      active: () => listeners.size > 0,
      replace,
      subscribe(listener: () => void) {
        listeners.add(listener);
        if (listeners.size === 1 && read && !snapshot.data) {
          controller = new AbortController();
          const signal = controller.signal;
          read(signal).then(
            (data) => {
              if (!signal.aborted) replace(data);
            },
            (failure) => {
              if (!signal.aborted)
                publish({
                  data: null,
                  loading: false,
                  error:
                    failure instanceof Error
                      ? failure.message
                      : "The publishing pack could not be loaded. Retry the request.",
                });
            },
          );
        }
        return () => {
          listeners.delete(listener);
          if (!listeners.size) controller?.abort();
        };
      },
    };
  }, [read, refreshKey]);
  const result = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  return { ...result, replace: store.replace, active: store.active };
}
