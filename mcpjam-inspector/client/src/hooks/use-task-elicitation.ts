import { useEffect, useState, useCallback, useRef } from "react";
import {
  TaskElicitationRequest,
  respondToTaskElicitation,
  type TaskElicitationOwner,
} from "@/lib/apis/mcp-tasks-api";
import { addTokenToUrl } from "@/lib/session-token";
import { WebApiError } from "@/lib/apis/web/base";

type ElicitationExpiredEvent = {
  executionId: string;
  requestId: string;
};

/**
 * Hook to subscribe to task-related elicitation events via SSE.
 * Per MCP Tasks spec (2025-11-25): when a task is in input_required status,
 * the server sends elicitations with relatedTaskId in the metadata.
 */
export function useTaskElicitation(
  enabled: boolean = true,
  onExpired?: (event: ElicitationExpiredEvent) => void,
  onConnected?: () => void,
) {
  return useElicitationStream(
    enabled,
    "task",
    [],
    [],
    onExpired,
    onConnected,
  );
}

export function usePlaygroundElicitation(
  activeOwners: readonly TaskElicitationOwner[],
  chatSessionIds: readonly string[],
  enabled: boolean = true,
) {
  return useElicitationStream(
    enabled,
    "playground",
    activeOwners,
    chatSessionIds,
  );
}

function useElicitationStream(
  enabled: boolean,
  scope: "task" | "playground",
  activeOwners: readonly TaskElicitationOwner[] = [],
  chatSessionIds: readonly string[] = [],
  onExpired?: (event: ElicitationExpiredEvent) => void,
  onConnected?: () => void,
) {
  const [requests, setRequests] = useState<TaskElicitationRequest[]>([]);
  const [isResponding, setIsResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const activeOwnersRef = useRef(activeOwners);
  activeOwnersRef.current = activeOwners;
  const onExpiredRef = useRef(onExpired);
  const onConnectedRef = useRef(onConnected);
  const chatSessionScopeKey = JSON.stringify(
    [...new Set(chatSessionIds)].sort(),
  );
  const isOwnerActive = useCallback(
    (owner: TaskElicitationOwner | undefined) =>
      !!owner &&
      activeOwnersRef.current.some(
        (active) =>
          active.chatSessionId === owner.chatSessionId &&
          active.turnId === owner.turnId &&
          active.compareId === owner.compareId,
      ),
    [],
  );
  const visibleRequests =
    scope === "playground"
      ? requests.filter((request) => isOwnerActive(request.owner))
      : requests;
  const elicitation = visibleRequests[0] ?? null;

  useEffect(() => {
    onExpiredRef.current = onExpired;
    onConnectedRef.current = onConnected;
    if (!enabled || typeof EventSource === "undefined") {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const streamUrl = addTokenToUrl("/api/mcp/elicitation/stream");
    const separator = streamUrl.includes("?") ? "&" : "?";
    const scopedStreamUrl =
      scope === "playground"
        ? `${streamUrl}${separator}chatSessionIds=${encodeURIComponent(chatSessionScopeKey)}`
        : streamUrl;
    const es = new EventSource(scopedStreamUrl);
    eventSourceRef.current = es;
    es.onopen = () => onConnectedRef.current?.();

    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);

        if (
          data?.type === "elicitation_request" &&
          ((scope === "task" && data.relatedTaskId) ||
            (scope === "playground" &&
              !data.relatedTaskId &&
              typeof data.requestId === "string" &&
              data.requestId.startsWith("local:") &&
              typeof data.owner?.chatSessionId === "string" &&
              typeof data.owner?.turnId === "string" &&
              isOwnerActive(data.owner)))
        ) {
          const request = {
            requestId: data.requestId,
            message: data.message,
            schema: data.schema,
            timestamp: data.timestamp || new Date().toISOString(),
            relatedTaskId: data.relatedTaskId,
            owner: data.owner,
          };
          setRequests((current) => {
            if (scope === "task") return [request];
            const activeRequests = current.filter((pending) =>
              isOwnerActive(pending.owner),
            );
            return activeRequests.some(
              (pending) => pending.requestId === request.requestId,
            )
              ? activeRequests
              : [...activeRequests, request];
          });
        } else if (
          data?.type === "elicitation_complete" ||
          data?.type === "elicitation_aborted"
        ) {
          if (
            scope === "playground" &&
            (typeof data.requestId !== "string" ||
              !data.requestId.startsWith("local:") ||
              typeof data.owner?.chatSessionId !== "string" ||
              typeof data.owner?.turnId !== "string")
          ) {
            return;
          }
          setRequests((current) => {
            if (!data.requestId) return current.slice(1);
            if (typeof data.requestId !== "string") return current;
            if (
              scope === "playground" &&
              current.some(
                (pending) =>
                  pending.requestId === data.requestId &&
                  (pending.owner?.chatSessionId !== data.owner.chatSessionId ||
                    pending.owner?.turnId !== data.owner.turnId ||
                    pending.owner?.compareId !== data.owner.compareId),
              )
            ) {
              return current;
            }
            return current.filter(
              (pending) => pending.requestId !== data.requestId,
            );
          });
        } else if (
          data?.type === "elicitation_expired" &&
          typeof data.executionId === "string" &&
          typeof data.requestId === "string"
        ) {
          onExpiredRef.current?.({
            executionId: data.executionId,
            requestId: data.requestId,
          });
        }
      } catch {
        // Silently ignore malformed SSE messages
      }
    };

    es.onerror = () => {
      // EventSource will auto-reconnect
    };

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [chatSessionScopeKey, enabled, isOwnerActive, onConnected, onExpired, scope]);

  const respond = useCallback(
    async (
      action: "accept" | "decline" | "cancel",
      content?: Record<string, unknown>,
    ) => {
      const request = elicitation;
      if (
        !request ||
        (scope === "playground" && !isOwnerActive(request.owner))
      )
        return;

      setIsResponding(true);
      setError(null);

      try {
        await respondToTaskElicitation(
          request.requestId,
          action,
          content,
          request.owner,
        );
        setRequests((current) =>
          current.filter((pending) => pending.requestId !== request.requestId),
        );
      } catch (err) {
        const expired = err instanceof WebApiError && err.status === 404;
        const message = expired
          ? "This form expired. Send your message again to open a new form."
          : err instanceof Error ? err.message : "Failed to respond";
        if (expired) {
          setRequests((current) =>
            current.filter((pending) => pending.requestId !== request.requestId),
          );
        }
        setError(message);
        throw err;
      } finally {
        setIsResponding(false);
      }
    },
    [elicitation, isOwnerActive, scope],
  );

  const clear = useCallback(() => {
    setRequests([]);
    setError(null);
  }, []);

  return { elicitation, isResponding, error, respond, clear };
}
