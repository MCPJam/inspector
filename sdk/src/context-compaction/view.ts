import { findLatestUserMessageIndex } from "./cut.js";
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
