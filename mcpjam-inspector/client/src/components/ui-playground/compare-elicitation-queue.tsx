import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { ElicitationRequestDialog } from "@/components/elicitation/ElicitationRequestDialog";
import { useDeadlineClock } from "@/hooks/use-contract-expiry";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";

type Answer = Parameters<
  ComponentProps<typeof ElicitationRequestDialog>["onRespond"]
>[0];
type Lane = {
  label: string;
  requests: readonly HostedElicitationRequestEvent[];
  respond: (answer: Answer) => Promise<boolean>;
};
type Entry = {
  lane: string;
  request: HostedElicitationRequestEvent;
  label: string;
  respond: Lane["respond"];
};
const CompareElicitations = createContext<
  ((id: string, lane?: Lane) => void) | null
>(null);

export function useCompareElicitationLane(
  chatSessionId: string,
  lane: Lane,
  enabled = true,
) {
  const register = useContext(CompareElicitations);
  const publish = enabled ? register : null;
  const instance = useId();
  const id = JSON.stringify([instance, chatSessionId]);
  const { label, requests, respond } = lane;
  useLayoutEffect(() => () => publish?.(id), [id, publish]);
  useLayoutEffect(() => {
    if (!publish) return;
    publish(id, {
      label,
      requests: requests.filter(
        (request) => request.chatSessionId === chatSessionId,
      ),
      respond,
    });
  }, [chatSessionId, id, label, publish, requests, respond]);
}

export function CompareElicitationLane({
  chatSessionId,
  ...lane
}: Lane & { chatSessionId: string }) {
  useCompareElicitationLane(chatSessionId, lane);
  return null;
}

function createQueue() {
  let entries: Entry[] = [];
  const listeners = new Set<() => void>();
  const answered = new Set<string>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  function publish(id: string, lane?: Lane) {
    const requests = new Map(
      lane?.requests
        .filter(
          (request) =>
            !request.hasPrivateSchema && request.expiresAt > Date.now(),
        )
        .map((request) => [request.rendezvousId, request]),
    );
    if (!requests.size && !entries.some((entry) => entry.lane === id)) return;
    for (const entry of entries) {
      if (entry.lane === id && !requests.has(entry.request.rendezvousId)) {
        answered.delete(entryKey(entry));
      }
    }
    entries = entries.flatMap((entry) => {
      if (entry.lane !== id) return [entry];
      const request = requests.get(entry.request.rendezvousId);
      if (!request || !lane) return [];
      requests.delete(request.rendezvousId);
      return [{ lane: id, request, label: lane.label, respond: lane.respond }];
    });
    if (lane) {
      for (const request of requests.values()) {
        entries.push({
          lane: id,
          request,
          label: lane.label,
          respond: lane.respond,
        });
      }
    }
    notify();
  }

  return {
    publish,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => entries,
    isAnswered: (key: string) => answered.has(key),
    markAnswered(key: string) {
      if (!entries.some((entry) => entryKey(entry) === key)) return;
      answered.add(key);
      entries = [...entries];
      notify();
    },
  };
}

export function CompareElicitationQueue({ children }: { children: ReactNode }) {
  const [queue] = useState(createQueue);
  const [submitting, setSubmitting] = useState<string>();
  const inFlight = useRef(new Set<string>());
  const entries = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const firstPending = (available: readonly Entry[]) => {
    const now = Date.now();
    return available.find(
      (entry) =>
        entry.request.expiresAt > now && !queue.isAnswered(entryKey(entry)),
    );
  };
  const active = firstPending(entries);
  const key = active && entryKey(active);
  useDeadlineClock(active?.request.expiresAt);

  return (
    <CompareElicitations.Provider value={queue.publish}>
      {children}
      <ElicitationRequestDialog
        key={key}
        request={active?.request ?? null}
        paneLabel={active?.label}
        loading={key !== undefined && key === submitting}
        onRespond={async (answer) => {
          const current = firstPending(queue.getSnapshot());
          if (
            !key ||
            !current ||
            entryKey(current) !== key ||
            current.request.rendezvousId !== answer.rendezvousId ||
            inFlight.current.has(key)
          )
            return;
          inFlight.current.add(key);
          setSubmitting(key);
          try {
            if (await current.respond(answer)) queue.markAnswered(key);
          } finally {
            inFlight.current.delete(key);
            setSubmitting((previous) =>
              previous === key ? undefined : previous,
            );
          }
        }}
      />
    </CompareElicitations.Provider>
  );
}

function entryKey(entry: Entry) {
  return JSON.stringify([entry.lane, entry.request.rendezvousId]);
}
