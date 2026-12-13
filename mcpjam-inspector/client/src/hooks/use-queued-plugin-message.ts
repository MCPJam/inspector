import { useCallback, useRef } from "react";
import { toast } from "sonner";
import type { AppMessageReplyState } from "@/lib/app-message-dispatch";
import type { PluginMessageIntent } from "@/shared/plugin-message";

type Target = "active" | "new";

type Mode = "send" | "draft";

type QueuedMessage = {
  intent: PluginMessageIntent;
  target: Target;
  mode: Mode;
  isLive: () => boolean;
};

type PendingMessage = QueuedMessage & {
  dismiss: () => void;
  finish: (error?: unknown) => void;
};

type Dispatch = (
  intent: PluginMessageIntent,
  target: Target,
  isLive: () => boolean,
  mode: Mode,
) => Promise<boolean>;

export function useQueuedPluginMessage() {
  const waiting = useRef<PendingMessage | null>(null);

  const take = useCallback((item: PendingMessage) => {
    if (waiting.current !== item) return false;
    waiting.current = null;
    item.dismiss();
    return true;
  }, []);

  const cancel = useCallback(
    (item: PendingMessage, code: string) => {
      if (!take(item)) return;
      toast.info(
        item.mode === "draft"
          ? "Your queued App draft was canceled."
          : "Your queued App message was canceled.",
      );
      item.finish({ code });
    },
    [take],
  );

  const cancelPending = useCallback(() => {
    if (waiting.current) cancel(waiting.current, "PLUGIN_WORKSPACE_CANCELLED");
  }, [cancel]);

  const enqueue = useCallback(
    (message: QueuedMessage, signal?: AbortSignal) => {
      if (signal?.aborted || !message.isLive()) return false;
      const id = toast.info(
        message.mode === "draft"
          ? "Your draft will open in a new chat after the current reply."
          : "Your message will be sent after the current reply.",
        { duration: Infinity },
      );
      const applied = new Promise<unknown>((finish) => {
        const item: PendingMessage = {
          ...message,
          dismiss: () => {
            signal?.removeEventListener("abort", onAbort);
            toast.dismiss(id);
          },
          finish,
        };
        const onAbort = () => cancel(item, "PLUGIN_INSTANCE_CANCELLED");
        waiting.current = item;
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      return { applied };
    },
    [cancel],
  );

  const flush = useCallback(
    (reply: AppMessageReplyState, dispatch: Dispatch) => {
      const item = waiting.current;
      if (!item) return;
      if (!item.isLive() || reply === "interrupted") {
        cancel(item, "PLUGIN_WORKSPACE_CANCELLED");
        return;
      }
      if (reply !== "ready" || !take(item)) return;

      const failed = (error: unknown) => {
        toast.error(
          item.mode === "draft"
            ? "Couldn't open your queued App draft. Try opening it again."
            : "Couldn't send your queued App message. Try sending it again.",
        );
        item.finish(error ?? { code: "refused" });
      };
      void dispatch(item.intent, item.target, item.isLive, item.mode).then((applied) => {
        if (applied) item.finish();
        else failed({ code: "refused" });
      }, failed);
    },
    [cancel, take],
  );

  const hasPending = useCallback(() => waiting.current !== null, []);
  return { enqueue, hasPending, cancelPending, flush };
}
