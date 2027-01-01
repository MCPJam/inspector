export const LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE =
  "data-local-elicitation" as const;
export const LOCAL_PLAYGROUND_MRTR_VERSION = 1;

export type LocalPlaygroundElicitationOwner = {
  chatSessionId: string;
  turnId: string;
  compareId?: string;
};

export type LocalPlaygroundElicitationEvent =
  | {
      kind: "request";
      requestId: string;
      owner: LocalPlaygroundElicitationOwner;
      serverId?: string;
      message: string;
      schema?: unknown;
      origin?: "mrtr";
      timestamp: string;
    }
  | {
      kind: "completed" | "aborted";
      requestId: string;
      owner: LocalPlaygroundElicitationOwner;
    }
  | {
      kind: "turn_disposed";
      owner: LocalPlaygroundElicitationOwner;
    };

export type LocalPlaygroundElicitationRequest = Extract<
  LocalPlaygroundElicitationEvent,
  { kind: "request" }
>;

export function isLocalPlaygroundElicitationDataPart(
  part: unknown,
): part is {
  type: typeof LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE;
  data: LocalPlaygroundElicitationEvent;
} {
  if (!part || typeof part !== "object" || !("type" in part) || !("data" in part)) {
    return false;
  }
  const event = part.data;
  if (
    part.type !== LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE ||
    !event ||
    typeof event !== "object" ||
    !("kind" in event) ||
    !("requestId" in event) ||
    typeof event.requestId !== "string" ||
    !("owner" in event) ||
    !event.owner ||
    typeof event.owner !== "object" ||
    !("chatSessionId" in event.owner) ||
    typeof event.owner.chatSessionId !== "string" ||
    !("turnId" in event.owner) ||
    typeof event.owner.turnId !== "string"
  ) {
    return false;
  }
  if (
    "compareId" in event.owner &&
    event.owner.compareId !== undefined &&
    typeof event.owner.compareId !== "string"
  ) {
    return false;
  }
  if (event.kind === "request") {
    return (
      "message" in event &&
      typeof event.message === "string" &&
      "timestamp" in event &&
      typeof event.timestamp === "string"
    );
  }
  return event.kind === "completed" || event.kind === "aborted";
}

export function applyLocalPlaygroundElicitationEvent(
  current: LocalPlaygroundElicitationRequest[],
  event: LocalPlaygroundElicitationEvent,
): LocalPlaygroundElicitationRequest[] {
  if (event.kind === "request") {
    return current.some((request) => request.requestId === event.requestId)
      ? current
      : [...current, event];
  }
  if (event.kind === "turn_disposed") {
    return current.filter(
      (request) =>
        request.owner.chatSessionId !== event.owner.chatSessionId ||
        request.owner.turnId !== event.owner.turnId ||
        request.owner.compareId !== event.owner.compareId,
    );
  }
  return current.filter(
    (request) =>
      request.requestId !== event.requestId ||
      request.owner.chatSessionId !== event.owner.chatSessionId ||
      request.owner.turnId !== event.owner.turnId ||
      request.owner.compareId !== event.owner.compareId,
  );
}
