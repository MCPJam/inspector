interface Semaphore {
  limit: number;
  active: number;
  waiters: Array<() => void>;
}

const semaphores = new Map<string, Semaphore>();

export function setupConcurrencyForRate(
  requestsPerMinute?: number,
): number | undefined {
  if (!requestsPerMinute) return undefined;
  return Math.max(1, Math.min(3, Math.floor(requestsPerMinute / 15)));
}

async function acquireKey(
  key: string,
  limit: number,
  signal: AbortSignal,
): Promise<() => void> {
  signal.throwIfAborted();
  let sem = semaphores.get(key);
  if (!sem) {
    sem = { limit, active: 0, waiters: [] };
    semaphores.set(key, sem);
  }
  if (sem.active < sem.limit) {
    sem.active++;
  } else {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = sem!.waiters.indexOf(grant);
        if (idx >= 0) sem!.waiters.splice(idx, 1);
        reject(signal.reason);
      };
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        sem!.active++;
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      sem!.waiters.push(grant);
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    sem!.active--;
    const next = sem!.waiters.shift();
    if (next) {
      next();
    } else if (sem!.active === 0) {
      semaphores.delete(key);
    }
  };
}

export async function withSetupSlot<T>(
  args: {
    swarmRunId?: string;
    serverIds: readonly string[];
    requestsPerMinute?: number;
    signal: AbortSignal;
    onSlotAcquired?: (waitedMs: number) => void;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const limit = setupConcurrencyForRate(args.requestsPerMinute);
  if (!limit || !args.swarmRunId || args.serverIds.length === 0) {
    args.onSlotAcquired?.(0);
    return fn();
  }
  const keys = [...new Set(args.serverIds)]
    .sort()
    .map((serverId) => `${args.swarmRunId}:${serverId}`);
  const releases: Array<() => void> = [];
  const waitStartedAt = Date.now();
  try {
    for (const key of keys) {
      releases.push(await acquireKey(key, limit, args.signal));
    }
    args.onSlotAcquired?.(Date.now() - waitStartedAt);
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      releases[i]!();
    }
  }
}
