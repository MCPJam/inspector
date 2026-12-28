/**
 * One pending flush for a batching writer: the first `arm` starts the
 * countdown and later ones leave it running, so a steady stream of events
 * still flushes on time instead of pushing the flush back forever.
 */
export function createFlushTimer(flush: () => void, intervalMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    arm(delayMs = intervalMs) {
      timer ??= setTimeout(() => {
        timer = undefined;
        flush();
      }, delayMs);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
