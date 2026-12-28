import { randomUUID } from "node:crypto";
import type { PersistChatOutcome } from "./chat-ingestion.js";

export interface PersistedTurnTraceReceipt {
  chatSessionId: string;
  sessionId: string;
  turnId: string;
  updateId: string;
  previousUpdateId: string | null;
}

export function createTurnTraceUpdateId(): string {
  return randomUUID();
}

export function expectedTurnTraceReceipt(body: string):
  | {
      chatSessionId: string;
      turnId: string;
      updateId: string;
      expectedPreviousUpdateId: string | null;
    }
  | undefined {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const trace = parsed.turnTrace as Record<string, unknown> | undefined;
    if (
      typeof parsed.chatSessionId === "string" &&
      typeof parsed.turnId === "string" &&
      typeof parsed.turnTraceUpdateId === "string" &&
      (parsed.turnTraceExpectedPreviousUpdateId === null ||
        typeof parsed.turnTraceExpectedPreviousUpdateId === "string") &&
      trace?.turnId === parsed.turnId
    ) {
      return {
        chatSessionId: parsed.chatSessionId,
        turnId: parsed.turnId,
        updateId: parsed.turnTraceUpdateId,
        expectedPreviousUpdateId: parsed.turnTraceExpectedPreviousUpdateId,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function matchingTurnTraceReceipt(
  body: unknown,
  expected: ReturnType<typeof expectedTurnTraceReceipt>,
): PersistedTurnTraceReceipt | undefined {
  if (!expected || !body || typeof body !== "object") return undefined;
  const parsed = body as Record<string, unknown>;
  const receipt = parsed.turnTraceReceipt as Record<string, unknown> | undefined;
  if (
    typeof receipt?.chatSessionId === "string" &&
    typeof receipt.sessionId === "string" && receipt.sessionId.trim().length > 0 &&
    typeof receipt.turnId === "string" &&
    typeof receipt.updateId === "string" &&
    (receipt.previousUpdateId === null ||
      typeof receipt.previousUpdateId === "string") &&
    receipt?.chatSessionId === expected.chatSessionId &&
    receipt.sessionId === parsed.sessionId &&
    receipt.turnId === expected.turnId &&
    receipt.updateId === expected.updateId &&
    receipt.previousUpdateId === expected.expectedPreviousUpdateId
  ) {
    return {
      chatSessionId: receipt.chatSessionId,
      sessionId: receipt.sessionId,
      turnId: receipt.turnId,
      updateId: receipt.updateId,
      previousUpdateId: receipt.previousUpdateId,
    };
  }
  return undefined;
}

interface IngestSuccess {
  inventoryRevision?: unknown;
  version: number;
  skipped?: boolean;
  duplicateTurn?: boolean;
  sessionId?: unknown;
}

function isIngestSuccess(body: unknown): body is IngestSuccess {
  if (!body || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  return typeof value.version === "number" &&
    (value.skipped === undefined || typeof value.skipped === "boolean") &&
    (value.duplicateTurn === undefined || typeof value.duplicateTurn === "boolean");
}

export function confirmsTranscriptCommit(body: unknown): boolean {
  return isIngestSuccess(body) && (!body.skipped || body.duplicateTurn === true);
}

export function classifySuccessBody(
  parsed: unknown,
  turnTraceReceipt?: PersistedTurnTraceReceipt,
): PersistChatOutcome {
  if (!isIngestSuccess(parsed)) {
    return { outcome: "failed", failureKind: "protocol_error", status: 200 };
  }
  const sessionDocId =
    typeof parsed.sessionId === "string" && parsed.sessionId.length > 0
      ? { sessionDocId: parsed.sessionId }
      : {};
  const inventory = typeof parsed.inventoryRevision === "string" && parsed.inventoryRevision
    ? { inventoryRevision: parsed.inventoryRevision }
    : {};
  if (parsed.skipped) {
    return parsed.duplicateTurn
      ? {
          outcome: "duplicate",
          version: parsed.version,
          ...sessionDocId,
          ...inventory,
          ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
        }
      : { outcome: "skipped", version: parsed.version, ...sessionDocId };
  }
  return {
    outcome: "saved",
    ...inventory,
    version: parsed.version,
    ...sessionDocId,
    ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
  };
}
