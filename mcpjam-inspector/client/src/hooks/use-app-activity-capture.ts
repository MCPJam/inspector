/**
 * Saves what each MCP App in a signed-in chat does after it opens (its load,
 * its tool calls, the messages that start turns), so the chat's exported
 * traces show it under the tool call that opened the App. No screen reads
 * it. One recorder serves the page: the widget host feeds it every logged
 * bridge frame, and each chat tells it which tool calls are its own.
 */
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { UIMessage } from "@ai-sdk/react";
import { tryResolveProjectServer } from "@/lib/apis/web/context";
import { flushWhenPageHides } from "@/lib/server-canvas/apps-bridge-observer";
import type { AppTrafficFrame } from "@/lib/app-activity/frame-reader";
import {
  createAppActivityRecorder,
  type AppActivityChat,
} from "@/lib/app-activity/recorder";
import type {
  RecordAppActivityArgs,
  RecordAppActivityResult,
} from "@/shared/app-activity";

const recordAppActivity = makeFunctionReference<
  "mutation",
  RecordAppActivityArgs,
  RecordAppActivityResult | null
>("chatSessionAppActivity:record");

let pageRecorder: ReturnType<typeof createAppActivityRecorder> | undefined;

function appActivityRecorder() {
  if (!pageRecorder) {
    const recorder = createAppActivityRecorder({
      resolveServer: (serverKey) =>
        tryResolveProjectServer(serverKey)?.serverId,
    });
    // Registered once, for the one recorder, for the page's lifetime.
    flushWhenPageHides(() => void recorder.flush());
    pageRecorder = recorder;
  }
  return pageRecorder;
}

/** Wraps the widget host's traffic sink so App activity is read from it. */
export function useAppActivityObservations<Event extends AppTrafficFrame>(
  addLog: (event: Event) => void,
): (event: Event) => void {
  return useCallback(
    (event: Event) => {
      addLog(event);
      try {
        appActivityRecorder().observe(event);
      } catch (error) {
        // Capture must never break the bridge it reads.
        console.debug("[app-activity] frame skipped", error);
      }
    },
    [addLog],
  );
}

/** Each tool call in the chat, by id, with the tool it called. */
function toolNamesOf(messages: UIMessage[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      const { type, toolCallId, toolName } = part as {
        type?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
      };
      if (typeof type !== "string" || typeof toolCallId !== "string") continue;
      if (type === "dynamic-tool" && typeof toolName === "string") {
        names.set(toolCallId, toolName);
      } else if (type.startsWith("tool-")) {
        names.set(toolCallId, type.slice("tool-".length));
      }
    }
  }
  return names;
}

/** A registration has nothing to report back to React. */
const registered = () => true;

export function useAppActivityCapture({
  enabled,
  ready,
  chatSessionId,
  messages,
  persistedSnapshotToolCallIds,
}: {
  /** A signed-in chat saved to the account, not a scenario chat. */
  enabled: boolean;
  /** No turn is streaming, so the chat's session row can exist. */
  ready: boolean;
  chatSessionId: string;
  messages: UIMessage[];
  /** Tool calls restored with the chat: their Apps record no load. */
  persistedSnapshotToolCallIds?: string[];
}): void {
  const convex = useConvex();
  const write = useCallback(
    (args: RecordAppActivityArgs) => convex.mutation(recordAppActivity, args),
    [convex],
  );
  const toolNames = useMemo(() => toolNamesOf(messages), [messages]);
  const restoredToolCallIds = useMemo(
    () => new Set(persistedSnapshotToolCallIds ?? []),
    [persistedSnapshotToolCallIds],
  );
  // The recorder reads the chat when it needs it, so it always sees this
  // render's tool calls and turn state without a re-registration.
  const chat: AppActivityChat = {
    chatSessionId,
    write,
    toolNames,
    restoredToolCallIds,
    ready,
  };
  const chatRef = useRef(chat);
  chatRef.current = chat;
  // Subscribing registers the chat with the page's recorder while it is
  // mounted and enabled; unsubscribing removes it. Activity it captured
  // before then, or before the view moved to another chat, is still written:
  // the recorder keeps the outgoing chat until its buffer drains, and the
  // write itself is refused once the user is signed out.
  const subscribe = useCallback(
    () =>
      enabled
        ? appActivityRecorder().register(() => chatRef.current)
        : () => {},
    [enabled],
  );
  useSyncExternalStore(subscribe, registered);
}
