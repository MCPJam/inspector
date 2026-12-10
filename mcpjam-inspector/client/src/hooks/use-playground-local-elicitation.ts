import { useCallback, useRef, useState } from "react";
import { respondToTaskElicitation } from "@/lib/apis/mcp-tasks-api";
import { WebApiError } from "@/lib/apis/web/base";
import {
  applyLocalPlaygroundElicitationEvent,
  isLocalPlaygroundElicitationDataPart,
  type LocalPlaygroundElicitationRequest,
  type LocalPlaygroundElicitationEvent,
  type LocalPlaygroundElicitationOwner,
} from "@/shared/local-playground-elicitation";

export function usePlaygroundLocalElicitationStream(
  chatSessionId: string | null,
  onEvent?: (event: LocalPlaygroundElicitationEvent) => void,
) {
  const eventHandlerRef = useRef(onEvent);
  eventHandlerRef.current = onEvent;
  const ownersRef = useRef(new Map<string, LocalPlaygroundElicitationOwner>());
  const activeChatSessionRef = useRef<string | null>(chatSessionId);
  activeChatSessionRef.current = chatSessionId;

  const setActiveChatSessionId = useCallback((sessionId: string | null) => {
    activeChatSessionRef.current = sessionId;
  }, []);
  const handleDataPart = useCallback(
    (part: unknown, currentChatSessionId: string | null) => {
      if (!isLocalPlaygroundElicitationDataPart(part)) return false;
      const event = part.data;
      if (
        activeChatSessionRef.current !== currentChatSessionId ||
        event.owner.chatSessionId !== currentChatSessionId
      ) {
        return true;
      }
      if (event.kind === "request") {
        ownersRef.current.set(event.requestId, event.owner);
      } else if (event.kind !== "turn_disposed") {
        ownersRef.current.delete(event.requestId);
      }
      eventHandlerRef.current?.(event);
      return true;
    },
    [],
  );
  const disposeOwners = useCallback((sessionId: string) => {
    const disposedOwners = new Map<string, LocalPlaygroundElicitationOwner>();
    for (const [requestId, owner] of ownersRef.current) {
      if (owner.chatSessionId !== sessionId) continue;
      disposedOwners.set(
        JSON.stringify([owner.chatSessionId, owner.turnId, owner.compareId]),
        owner,
      );
      ownersRef.current.delete(requestId);
    }
    for (const owner of disposedOwners.values()) {
      eventHandlerRef.current?.({ kind: "turn_disposed", owner });
    }
  }, []);

  return { handleDataPart, disposeOwners, setActiveChatSessionId };
}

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
