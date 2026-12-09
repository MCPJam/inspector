/**
 * What a recorded chat still has to write before it can be compiled: the
 * decision receipts the Playground queues per turn, and any other recording
 * that registers here (app actions). Each source writes a turn's records once
 * the turn is saved, so the state is read after one more write pass.
 */
export interface RecordingWrites {
  /** Records still waiting for the chat's turns to be saved. */
  pending(chatSessionId: string): number;
  /** Records given up on: their write was refused, or their turn was never saved. */
  lost(chatSessionId: string): number;
  /** Writes what is queued. */
  flush(): Promise<void>;
}

/**
 * `written`: everything recorded in the chat is on its turn. `waiting`: the
 * last turn isn't saved yet, so ask again. `lost`: some records were dropped,
 * so a case compiled from the chat would miss them.
 */
export type RecordingWriteState = "written" | "waiting" | "lost";

const sources = new Set<RecordingWrites>();

export function registerRecordingWrites(source: RecordingWrites) {
  sources.add(source);
}

/** Where the chat's recording stands; writes what is queued first. */
export async function recordingWriteState(chatSessionId: string): Promise<RecordingWriteState> {
  const waiting = [...sources].filter((source) => source.pending(chatSessionId) > 0);
  await Promise.all(waiting.map((source) => source.flush()));
  if ([...sources].some((source) => source.lost(chatSessionId) > 0)) return "lost";
  return waiting.every((source) => source.pending(chatSessionId) === 0) ? "written" : "waiting";
}
