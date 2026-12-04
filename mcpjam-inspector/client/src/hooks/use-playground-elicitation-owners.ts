import { useCallback, useMemo, useState } from "react";
import type { UIMessage } from "ai";
import type { TaskElicitationOwner } from "@/lib/apis/mcp-tasks-api";

type UsePlaygroundElicitationOwnersOptions = {
  chatSessionId: string;
  compareMode: boolean;
  messages: UIMessage[];
};

export function usePlaygroundElicitationOwners({
  chatSessionId,
  compareMode,
  messages,
}: UsePlaygroundElicitationOwnersOptions) {
  const [compareOwners, setCompareOwners] = useState<
    Record<string, TaskElicitationOwner>
  >({});
  const [compareChatSessions, setCompareChatSessions] = useState<
    Record<string, string>
  >({});

  const onCompareOwnerChange = useCallback(
    (compareId: string, owner: TaskElicitationOwner | null) =>
      setCompareOwners((current) => {
        const previous = current[compareId];
        if (
          (!owner && !previous) ||
          (owner &&
            previous?.chatSessionId === owner.chatSessionId &&
            previous.turnId === owner.turnId &&
            previous.compareId === owner.compareId)
        ) {
          return current;
        }
        const next = { ...current };
        if (owner) next[compareId] = owner;
        else delete next[compareId];
        return next;
      }),
    [],
  );

  const onCompareChatSessionChange = useCallback(
    (compareId: string, sessionId: string | null) =>
      setCompareChatSessions((current) => {
        if (current[compareId] === sessionId) return current;
        const next = { ...current };
        if (sessionId) next[compareId] = sessionId;
        else delete next[compareId];
        return next;
      }),
    [],
  );

  const activeOwners = useMemo(() => {
    if (compareMode) return Object.values(compareOwners);
    const lastUserMessage = [...messages]
      .reverse()
      .find((message) => message.role === "user");
    return chatSessionId && lastUserMessage
      ? [{ chatSessionId, turnId: lastUserMessage.id }]
      : [];
  }, [chatSessionId, compareMode, compareOwners, messages]);

  const chatSessionIds = useMemo(() => {
    const sessionIds = compareMode
      ? Object.values(compareChatSessions)
      : [chatSessionId];
    return [...new Set(sessionIds.filter((sessionId) => !!sessionId))];
  }, [chatSessionId, compareChatSessions, compareMode]);

  return {
    activeOwners,
    chatSessionIds,
    onCompareOwnerChange,
    onCompareChatSessionChange,
  };
}
