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
    typeof receipt.sessionId === "string" &&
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

export function confirmsTranscriptCommit(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const parsed = body as {
    version?: unknown;
    skipped?: unknown;
    duplicateTurn?: unknown;
  };
  return (
    typeof parsed.version === "number" &&
    (parsed.skipped !== true || parsed.duplicateTurn === true)
  );
}

export function classifySuccessBody(
  body: unknown,
  turnTraceReceipt?: PersistedTurnTraceReceipt,
): PersistChatOutcome {
  const parsed = body as
    | {
        skipped?: boolean;
        duplicateTurn?: boolean;
        version?: number;
        sessionId?: unknown;
      }
    | null
    | undefined;

  if (!parsed || typeof parsed.version !== "number") {
    return { outcome: "failed", failureKind: "protocol_error", status: 200 };
  }
  const sessionDocId =
    typeof parsed.sessionId === "string" && parsed.sessionId.length > 0
      ? { sessionDocId: parsed.sessionId }
      : {};
  if (parsed.skipped) {
    return parsed.duplicateTurn
      ? {
          outcome: "duplicate",
          version: parsed.version,
          ...sessionDocId,
          ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
        }
      : { outcome: "skipped", version: parsed.version, ...sessionDocId };
  }
  return {
    outcome: "saved",
    version: parsed.version,
    ...sessionDocId,
    ...(turnTraceReceipt ? { turnTraceReceipt } : {}),
  };
}
