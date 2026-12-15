import { useCallback, useEffect, useRef } from "react";
import type {
  AppMessageReplyState,
  AppMessageSender,
} from "@/lib/app-message-dispatch";
import { useQueuedPluginMessage } from "./use-queued-plugin-message";
import {
  parsePluginMessage,
  pluginMessageDraftIntentSchema,
  pluginMessageIntentSchema,
  pluginMessageSendMode,
  type PluginMessageIntent,
} from "@/shared/plugin-message";
import {
  useOwnedChatAction,
  type OwnedChatActionOptions,
} from "./use-owned-chat-action";

export function usePluginMessage(
  options: Omit<OwnedChatActionOptions<PluginMessageIntent>, "accepts"> & {
    threadId: string;
    queue?: {
      scope: string;
      readReply: () => AppMessageReplyState;
      blocked: boolean;
      captureSource?: (signal?: AbortSignal) => () => boolean;
    };
  },
) {
  const current = useRef(options);
  current.current = options;
  const { enqueue, hasPending, cancelPending, flush } = useQueuedPluginMessage();
  const action = useOwnedChatAction({
    ...options,
    accepts: () => true,
    onDispose: cancelPending,
    send: async (intent, isCurrent) => {
      const destination = options.newChat?.threadId;
      if (
        destination &&
        destination !== intent.sourceThreadId &&
        pluginMessageSendMode(intent.params).target === "active"
      ) {
        // The live App still belongs to the source row. Admit the transfer
        // there before sending into the already-open conflict continuation.
        const meta = intent.params._meta;
        const prepared = await options.prepareNew?.(
          {
            ...intent,
            params: {
              ...intent.params,
              _meta: {
                ...meta,
                "openai/message": {
                  ...meta?.["openai/message"],
                  target: "new",
                },
              },
            },
          },
          isCurrent,
        );
        if (!prepared?.preparationToken || !isCurrent()) return false;
        return options.send(prepared, isCurrent);
      }
      return options.send(intent, isCurrent);
    },
  });
  // Recovery can take or release its send lock without changing SDK status.
  // Check after each commit so a queued send sees the live lock.
  useEffect(() => {
    const queue = current.current.queue;
    if (queue && hasPending()) flush(queue.readReply(), action.dispatch);
  });
  const send = useCallback<AppMessageSender>(
    async (value, requireLive, signal) => {
      const mode = pluginMessageSendMode(parsePluginMessage(value.params));
      // A draft is checked block by block here, before any chat changes.
      const intent = (
        mode.send ? pluginMessageIntentSchema : pluginMessageDraftIntentSchema
      ).parse(value);
      if (intent.sourceThreadId !== current.current.threadId) return false;
      // An App cannot author a server transfer receipt. Only prepareNew may add it.
      if (intent.preparationToken) return false;
      if (mode.send && mode.target === "new" && !current.current.prepareNew)
        return false;
      const canQueue = mode.send || mode.target === "new";
      const dispatchMode = mode.send ? "send" : "draft";
      if (canQueue && hasPending()) {
        if (signal?.aborted || !requireLive()) return false;
        throw Object.assign(
          new Error("An App message is already queued for this chat."),
          { code: "refused" },
        );
      }
      const queue = current.current.queue;
      if (canQueue && queue?.readReply() === "busy") {
        const start = current.current;
        // Drafts need an editable composer. Send readiness is checked only
        // for sends, and the new-chat draft's streaming block clears on drain.
        const blocked = mode.send ? queue.blocked : start.draftBlocked || !start.draft;
        if (blocked || (mode.target === "new" && !start.newChat)) return false;
        const source = queue.captureSource?.(signal);
        return enqueue(
          {
            intent,
            target: mode.target,
            mode: dispatchMode,
            isLive: () =>
              current.current.queue?.scope === queue.scope &&
              requireLive() &&
              (source?.() ?? true),
          },
          signal,
        );
      }
      return action.dispatch(
        intent,
        mode.target,
        requireLive,
        dispatchMode,
      );
    },
    [action.dispatch, enqueue, hasPending],
  );
  return { send, pending: action.pending, cancelPending };
}
