import type { ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { describeConvexFailure } from "@/lib/convex-error";
import { savedPostUrl } from "@/shared/conformance-events-input";
import {
  EVENTS_RULE_CHECK_CATALOG,
  type EventsRuleCheckId,
} from "@mcpjam/sdk/browser";
import type { EventsCheckInputs } from "./events-check-selection";
import type { ModeDraft } from "./events-conformance-draft";

type Target = { projectId: string; serverId: string };
export type SavedEventPost = {
  checkId: string;
  version: string;
  hasBody: boolean;
};
type Change = Target & { checkId: string; previous: string };
export const savedEventPostsQuery = makeFunctionReference<
  "query",
  Target,
  SavedEventPost[]
>("conformancePosts:list");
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
  saved: SavedEventPost[] | undefined;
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
  const saved = useQuery(savedEventPostsQuery, target);
  const write = useAction(save);
  const erase = useMutation(remove);
  return children({
    saved,
    save: (args) => write({ ...target, ...args }),
    remove: (checkId, previous) => erase({ ...target, checkId, previous }),
  });
}

export async function preparePosts(
  store: PostStore,
  inputs: EventsCheckInputs,
  drafts: Record<string, ModeDraft>,
  onSaved: (id: EventsRuleCheckId) => void,
) {
  const prepared = { ...inputs };
  for (const [key, target] of Object.entries(inputs)) {
    const id = key as EventsRuleCheckId;
    const trigger = target?.trigger;
    if (!target || trigger?.kind !== "url") continue;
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
    } catch (error) {
      const { refusal, message } = describeConvexFailure(error, "");
      const title =
        EVENTS_RULE_CHECK_CATALOG.find((check) => check.id === id)?.title ?? id;
      throw new Error(
        refusal
          ? `${title}. ${message}`
          : "Could not save the POST trigger. Check the URL and JSON body, then try again.",
      );
    }
    onSaved(id);
    const masked = { ...trigger, url: savedPostUrl(id, version) };
    delete masked.body;
    prepared[id] = { ...target, trigger: masked };
  }
  return prepared;
}
