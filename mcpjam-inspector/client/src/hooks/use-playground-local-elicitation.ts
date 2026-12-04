import { useCallback, useState } from "react";
import { respondToTaskElicitation } from "@/lib/apis/mcp-tasks-api";
import { WebApiError } from "@/lib/apis/web/base";
import {
  applyLocalPlaygroundElicitationEvent,
  type LocalPlaygroundElicitationRequest,
  type LocalPlaygroundElicitationEvent,
} from "@/shared/local-playground-elicitation";

export function usePlaygroundLocalElicitationQueue() {
  const [requests, setRequests] = useState<LocalPlaygroundElicitationRequest[]>([]);
  const handleEvent = useCallback((event: LocalPlaygroundElicitationEvent) => {
    setRequests((current) => applyLocalPlaygroundElicitationEvent(current, event));
  }, []);
  const removeRequest = useCallback((requestId: string) => {
    setRequests((current) =>
      current.filter((request) => request.requestId !== requestId),
    );
  }, []);
  const respond = useCallback(
    async (
      request: LocalPlaygroundElicitationRequest,
      action: "accept" | "decline" | "cancel",
      content?: Record<string, unknown>,
    ) => {
      try {
        await respondToTaskElicitation(
          request.requestId,
          action,
          content,
          request.owner,
        );
      } catch (error) {
        if (error instanceof WebApiError && error.status === 404) {
          removeRequest(request.requestId);
        }
        throw error;
      }
      removeRequest(request.requestId);
    },
    [removeRequest],
  );

  return { requests, handleEvent, respond };
}
