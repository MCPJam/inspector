import { useMemo, useSyncExternalStore } from "react";

type Snapshot<T> =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; value: T };

/** Subscribe to an abortable read for the current readiness selection. */
export function useReadinessResource<T>(
  load: ((signal: AbortSignal, attempt: number) => Promise<T>) | undefined,
  attempt = 0,
) {
  const resource = useMemo(() => {
    let snapshot: Snapshot<T> = { state: "loading" };
    let request: AbortController | undefined;
    const listeners = new Set<() => void>();
    function publish(next: Snapshot<T>, signal: AbortSignal) {
      if (signal.aborted) return;
      snapshot = next;
      listeners.forEach((listener) => listener());
    }
    return {
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        if (!request && load && snapshot.state === "loading") {
          request = new AbortController();
          const { signal } = request;
          void load(signal, attempt).then(
            (value) => publish({ state: "ready", value }, signal),
            () => publish({ state: "error" }, signal),
          );
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            request?.abort();
            request = undefined;
          }
        };
      },
    };
  }, [load, attempt]);
  return useSyncExternalStore(resource.subscribe, resource.getSnapshot);
}
