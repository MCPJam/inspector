import { useCallback, useRef, useState } from "react";
import type { UIMessage } from "ai";
import type { WidgetModelContextEntry } from "@/shared/chat-v2";
import {
  upsertWidgetModelContextEntry,
  type WidgetModelContextUpdate,
} from "@/lib/widget-model-context";

/**
 * The ordinary App context queued for the next turn, and the App's update
 * handler. The handler refuses an update synchronously (the App gets the
 * error), which a state updater can't do, so it reads the queue from a ref.
 */
export function useWidgetModelContextQueue() {
  const [queue, setQueueState] = useState<WidgetModelContextEntry[]>([]);
  const current = useRef(queue);
  const restorableToolCallIds = useRef<Set<string> | null>(null);
  const setQueue = useCallback(
    (
      next:
        | WidgetModelContextEntry[]
        | ((
            current: WidgetModelContextEntry[],
          ) => WidgetModelContextEntry[]),
    ) => {
      // An updater reads the ref, not the render that started an in-flight
      // send. That send's snapshot is already on the wire.
      const resolved = typeof next === "function" ? next(current.current) : next;
      current.current = resolved;
      setQueueState(resolved);
    },
    [],
  );
  // Only keep track of entries while an event send is awaiting acceptance.
  const pending = useRef(new Set<WidgetModelContextEntry>());
  const update = useCallback(
    (toolCallId: string, context: WidgetModelContextUpdate["context"]) => {
      setQueue(
        upsertWidgetModelContextEntry(current.current, toolCallId, context),
      );
      restorableToolCallIds.current?.add(toolCallId);
      // Even if another turn already consumed this update, an older send
      // must never put back its superseded copy.
      for (const entry of pending.current) {
        if (entry.toolCallId === toolCallId) pending.current.delete(entry);
      }
    },
    [setQueue],
  );
  // Puts back context a send never delivered. An App that updated since then
  // keeps its newer entry.
  const restore = useCallback(
    (unsent: readonly WidgetModelContextEntry[]) => {
      const queued = current.current;
      const missing = unsent.filter(
        (entry) =>
          (restorableToolCallIds.current === null ||
            restorableToolCallIds.current.has(entry.toolCallId)) &&
          !queued.some((next) => next.toolCallId === entry.toolCallId),
      );
      if (missing.length > 0) setQueue([...missing, ...queued]);
    },
    [setQueue],
  );
  const retainForMessages = useCallback(
    (messages: UIMessage[]) => {
      const toolCallIds = new Set(
        messages.flatMap((message) =>
          message.parts.flatMap((part) =>
            "toolCallId" in part && typeof part.toolCallId === "string"
              ? [part.toolCallId]
              : [],
          ),
        ),
      );
      // A send can be refused after hydration has removed its App, even
      // when that send already cleared the visible queue.
      restorableToolCallIds.current = toolCallIds;
      setQueue(
        current.current.filter((entry) => toolCallIds.has(entry.toolCallId)),
      );
    },
    [setQueue],
  );
  const drain = useCallback(() => {
    const entries = current.current;
    setQueue([]);
    return entries;
  }, [setQueue]);
  const reserve = useCallback(() => {
    const entries = drain();
    for (const entry of entries) pending.current.add(entry);
    return {
      entries,
      finish(restoreUnsent: boolean) {
        const unsent = entries.filter((entry) => pending.current.delete(entry));
        if (restoreUnsent) restore(unsent);
      },
    };
  }, [drain, restore]);
  return [queue, setQueue, update, restore, retainForMessages, drain, reserve] as const;
}
