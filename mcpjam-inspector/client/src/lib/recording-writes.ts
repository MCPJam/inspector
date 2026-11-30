/**
 * What a recorded chat still has to write before it can be compiled: the
 * decision receipts the Playground queues per turn, and any other recording
 * that registers here (app actions). Each source writes a turn's records once
 * the turn is saved, so "written" is checked after one more write pass.
 */
export interface RecordingWrites {
  /** Records still waiting for the chat's turns to be saved. */
  pending(chatSessionId: string): number;
  /** Writes what is queued. */
  flush(): Promise<void>;
}

const sources = new Set<RecordingWrites>();

export function registerRecordingWrites(source: RecordingWrites) {
  sources.add(source);
}

/** Whether everything recorded in the chat is written; writes what is queued first. */
export async function recordingWritten(chatSessionId: string): Promise<boolean> {
  const waiting = [...sources].filter((source) => source.pending(chatSessionId) > 0);
  await Promise.all(waiting.map((source) => source.flush()));
  return waiting.every((source) => source.pending(chatSessionId) === 0);
}
