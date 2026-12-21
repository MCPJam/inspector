import { useMemo, useState } from "react";
import type {
  MentionComposer,
  MentionPlugin,
} from "@/components/chat-v2/chat-input/prompts/mentions-popover";
import type { ContextAttachment } from "@/components/chat-v2/chat-input/attachments/context-attachment-chip";
import {
  pluginMentionLink,
  type PluginMentionSelection,
} from "@/shared/plugin-mentions";
import type {
  ClientIntentInput,
  IntentReceipt,
  SessionView,
} from "@/shared/client-session/types";

/**
 * The composer's @-mentions, from the session: "@" lists the servers whose
 * Apps offer mention search, and a search goes through the session, which
 * runs that server's search tool and holds what it found. A picked mention
 * stays in this composer as a chip, like its draft text; the session's `send`
 * takes text alone, so it doesn't go with the message yet.
 */
export function useSessionMentions(
  view: SessionView,
  send: (input: ClientIntentInput) => Promise<IntentReceipt>,
  latest: () => SessionView,
): { mentions?: MentionComposer; contextAttachments: ContextAttachment[] } {
  // Only the offered servers decide the composer's scope, not every new view.
  const offered = JSON.stringify(
    (view.apps.entries?.servers ?? []).flatMap(
      ({ serverId, name, icons, mentions }): MentionPlugin[] =>
        mentions
          ? [
              {
                serverId,
                name,
                ...(icons?.length ? { serverIcons: icons } : {}),
              },
            ]
          : [],
    ),
  );
  const [picked, setPicked] = useState<PluginMentionSelection[]>([]);
  const mentions = useMemo((): MentionComposer | undefined => {
    const plugins = JSON.parse(offered) as MentionPlugin[];
    if (!plugins.length) return undefined;
    return {
      scope: offered,
      plugins: async () => plugins,
      search: async (serverId, query, signal) => {
        const receipt = await send({ kind: "mention", serverId, query });
        signal.throwIfAborted();
        if (!receipt.ok)
          throw new Error("Couldn't search this server. Try again.");
        const entry = latest().apps.entries?.servers.find(
          (server) => server.serverId === serverId,
        )?.mentions;
        return entry?.found?.query === query
          ? entry.found.items.map((item) => ({
              serverId,
              toolName: entry.toolName,
              item,
            }))
          : [];
      },
      select: (selection) =>
        setPicked((old) => [...old, structuredClone(selection)]),
    };
  }, [offered, send, latest]);
  const contextAttachments = picked.map((selection, index) => {
    const link = pluginMentionLink(selection);
    return {
      id: `mention:${index}`,
      title: link.title ?? link.name,
      remove: () => setPicked((old) => old.filter((_, at) => at !== index)),
    };
  });
  return { mentions, contextAttachments };
}
