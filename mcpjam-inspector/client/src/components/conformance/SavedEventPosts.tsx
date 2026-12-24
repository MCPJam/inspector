import type { ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { savedPostUrl } from "@/shared/conformance-events-input";
import type { EventsConformanceModeTarget } from "@mcpjam/sdk/browser";
import type { EventsCheckId } from "@mcpjam/sdk";
import type { ModeDraft } from "./events-conformance-draft";

type Target = { projectId: string; serverId: string };
type Saved = { checkId: string; version: string; hasBody: boolean };
type Change = Target & { checkId: string; previous: string };
const list = makeFunctionReference<"query", Target, Saved[]>(
  "conformancePosts:list",
);
type Write = {
  checkId: string;
  previous: string | null;
  url: string;
  body?: string;
};
const save = makeFunctionReference<"action", Target & Write, string>(
  "conformancePostsNode:save",
);
const remove = makeFunctionReference<"mutation", Change, null>(
  "conformancePosts:remove",
);

export type PostStore = {
  saved: Saved[] | undefined;
  save: (args: Write) => Promise<string>;
  remove: (checkId: string, previous: string) => Promise<null>;
};

export function SavedEventPosts({
  target,
  children,
}: {
  target: Target;
  children: (store: PostStore) => ReactNode;
}) {
  const saved = useQuery(list, target);
  const write = useAction(save);
  const erase = useMutation(remove);
  return children({
    saved,
    save: (args) => write({ ...target, ...args }),
    remove: (checkId, previous) => erase({ ...target, checkId, previous }),
  });
}

type Inputs = Partial<Record<EventsCheckId, EventsConformanceModeTarget>>;
export async function preparePosts(
  store: PostStore,
  inputs: Inputs,
  drafts: Record<string, ModeDraft>,
  onSaved: (id: EventsCheckId) => void,
) {
  const prepared = { ...inputs };
  for (const [key, target] of Object.entries(inputs)) {
    const id = key as EventsCheckId;
    const trigger = target?.trigger;
    if (trigger?.kind !== "url") continue;
    const saved = store.saved?.find((row) => row.checkId === id);
    const previous = drafts[id]?.replacingPost;
    if (saved && !previous && trigger.url === savedPostUrl(id, saved.version))
      continue;
    if (!store.saved || previous !== saved?.version) {
      throw new Error("The saved trigger changed. Reload and try again.");
    }
    let version: string;
    try {
      version = await store.save({
        checkId: id,
        previous: previous ?? null,
        url: trigger.url,
        ...(trigger.body !== undefined
          ? { body: JSON.stringify(trigger.body) }
          : {}),
      });
    } catch {
      throw new Error(
        "Could not save the POST trigger. Check the URL and JSON body, then try again.",
      );
    }
    onSaved(id);
    const masked = { ...trigger, url: savedPostUrl(id, version) };
    delete masked.body;
    prepared[id] = { ...target, trigger: masked };
  }
  return prepared;
}
