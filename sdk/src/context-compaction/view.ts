import {
  assertSafeCompactionCut,
  findLatestUserMessageIndex,
} from "./cut.js";
import type {
  ContextCompactionMessage,
  ContextCompactionRecord,
} from "./types.js";

export function buildCompactedContextView<
  T extends ContextCompactionMessage,
>(
  messages: readonly T[],
  record: ContextCompactionRecord,
  createSummaryMessage: (record: ContextCompactionRecord) => T
): T[] {
  if (
    !Number.isSafeInteger(record.covers) ||
    record.covers < 1 ||
    record.covers > messages.length
  ) {
    throw new RangeError("Compaction covers must name a message prefix.");
  }
  assertSafeCompactionCut(messages, record.covers);
  const latestUserIndex = findLatestUserMessageIndex(messages);
  const repeatedUser =
    latestUserIndex >= 0 && latestUserIndex < record.covers
      ? [messages[latestUserIndex]]
      : [];
  return [
    createSummaryMessage(record),
    ...repeatedUser,
    ...messages.slice(record.covers),
  ];
}

export function buildContextCompactionSummaryInput<
  T extends ContextCompactionMessage,
>(
  messages: readonly T[],
  validatedPreviousRecord: ContextCompactionRecord | undefined,
  covers: number,
  createSummaryMessage: (record: ContextCompactionRecord) => T,
): T[] {
  if (!Number.isSafeInteger(covers) || covers < 1 || covers > messages.length) {
    throw new RangeError("Compaction covers must name a message prefix.");
  }
  assertSafeCompactionCut(messages, covers);
  if (!validatedPreviousRecord) return messages.slice(0, covers);
  if (
    !Number.isSafeInteger(validatedPreviousRecord.covers) ||
    validatedPreviousRecord.covers < 1 ||
    validatedPreviousRecord.covers >= covers
  ) {
    throw new RangeError("A new summary cut must extend the previous record.");
  }
  assertSafeCompactionCut(messages, validatedPreviousRecord.covers);
  return [
    createSummaryMessage(validatedPreviousRecord),
    ...messages.slice(validatedPreviousRecord.covers, covers),
  ];
}
