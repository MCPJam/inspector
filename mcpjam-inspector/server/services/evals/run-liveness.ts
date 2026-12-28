/**
 * The last moment this worker saw its run live.
 *
 * Cancel lands on the backend at once, but the worker learns of it only at
 * its next read of the run. Work that finished after the last read that came
 * back live may have finished after the user pressed Cancel.
 */
export function createRunLiveness(
  /** Reads the run once: true when it is live, false when the read failed. A stopped run rejects. */
  read: () => Promise<boolean>,
  now: () => number = Date.now,
) {
  let confirmedAt = Number.NEGATIVE_INFINITY;
  return {
    confirmedAt: () => confirmedAt,
    async check(): Promise<void> {
      const sentAt = now();
      if (await read()) confirmedAt = Math.max(confirmedAt, sentAt);
    },
  };
}

export type RunLiveness = ReturnType<typeof createRunLiveness>;
