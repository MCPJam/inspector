import { runBoundedCleanup } from "./delivery-watchers.js";

type Cleanup = { label: string; run: () => Promise<void> };

/** A receiver can finish allocating a slot after cancellation has won the race. */
export function createEventsCleanup(timeoutMs: number) {
  const tasks: Cleanup[] = [];
  let closing = false;
  return {
    add(label: string, run: Cleanup["run"]) {
      if (closing) {
        // The result has already been frozen. Release the late resource without
        // publishing another checkpoint or changing the completed run.
        void runBoundedCleanup([{ label, run }], timeoutMs);
      } else {
        tasks.push({ label, run });
      }
    },
    close() {
      closing = true;
      return runBoundedCleanup(tasks.reverse(), timeoutMs);
    },
    get closing() {
      return closing;
    },
  };
}
