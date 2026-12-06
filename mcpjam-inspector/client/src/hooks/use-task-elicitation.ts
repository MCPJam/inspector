import { useEffect, useState, useCallback, useRef } from "react";
import {
  TaskElicitationRequest,
  respondToTaskElicitation,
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
  onConnected?: (signal: AbortSignal) => void,
  onExecutionFinished?: (executionId: string, signal: AbortSignal) => void,
) {
  const [requests, setRequests] = useState<TaskElicitationRequest[]>([]);
  const elicitation = requests[0] ?? null;
  const [isResponding, setIsResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const onExpiredRef = useRef(onExpired);
  const onConnectedRef = useRef(onConnected);
  const onExecutionFinishedRef = useRef(onExecutionFinished);

  useEffect(() => {
    onExpiredRef.current = onExpired;
    onConnectedRef.current = onConnected;
    onExecutionFinishedRef.current = onExecutionFinished;
    if (!enabled || typeof EventSource === "undefined") {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const controller = new AbortController();
    const es = new EventSource(addTokenToUrl("/api/mcp/elicitation/stream"));
    eventSourceRef.current = es;
    es.onopen = () => onConnectedRef.current?.(controller.signal);

    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);

        if (
          data?.type === "elicitation_request" &&
          data.relatedTaskId
        ) {
          const request = {
            requestId: data.requestId,
            message: data.message,
            schema: data.schema,
            timestamp: data.timestamp || new Date().toISOString(),
            relatedTaskId: data.relatedTaskId,
            owner: data.owner,
          };
          setRequests([request]);
        } else if (
          data?.type === "elicitation_complete" ||
          data?.type === "elicitation_aborted"
        ) {
          setRequests((current) => {
            if (!data.requestId) return current.slice(1);
            if (typeof data.requestId !== "string") return current;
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
        } else if (
          data?.type === "tool_execution_finished" &&
          typeof data.executionId === "string"
        ) {
          onExecutionFinishedRef.current?.(data.executionId, controller.signal);
        }
      } catch {
        // Silently ignore malformed SSE messages
      }
    };

    es.onerror = () => {
      // EventSource will auto-reconnect
    };

    return () => {
      controller.abort();
      es.close();
      eventSourceRef.current = null;
    };
  }, [enabled, onConnected, onExpired, onExecutionFinished]);

  const respond = useCallback(
    async (
      action: "accept" | "decline" | "cancel",
      content?: Record<string, unknown>,
    ) => {
      const request = elicitation;
      if (!request) return;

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
    [elicitation],
  );

  const clear = useCallback(() => {
    setRequests([]);
    setError(null);
  }, []);

  return { elicitation, isResponding, error, respond, clear };
}
