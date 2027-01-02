/**
 * How an Interact step waits for its app. The app can still be mounting when
 * the step starts (its tool result rendered late), and the control it targets
 * can appear after the app mounts, so the step waits up to 15 s for both
 * before it fails.
 */

export const APP_WAIT_MS = 15_000;
/** What a click or typing step gave its target before the app wait existed. */
export const MIN_TARGET_WAIT_MS = 4_000;
const POLL_MS = 200;

export type AppWaitClock = {
  now(): number;
  sleep(ms: number): Promise<void>;
};

const realClock: AppWaitClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Polls `find` until it names the mounted app or `APP_WAIT_MS` passes.
 * Returns the app, if any, and how long the wait took.
 */
export async function waitForApp<T>(
  find: () => T | undefined,
  clock: AppWaitClock = realClock,
): Promise<{ app: T | undefined; waitedMs: number }> {
  const started = clock.now();
  for (;;) {
    const app = find();
    const waitedMs = clock.now() - started;
    if (app !== undefined || waitedMs >= APP_WAIT_MS) return { app, waitedMs };
    await clock.sleep(Math.min(POLL_MS, APP_WAIT_MS - waitedMs));
  }
}

/**
 * How long the step's target may take to appear once its app mounted: the
 * rest of the 15 s, and never less than the 4 s a target had before.
 */
export function targetWaitMs(appWaitedMs: number): number {
  return Math.max(MIN_TARGET_WAIT_MS, APP_WAIT_MS - appWaitedMs);
}
