/**
 * One queue for "at most N of these at once", shared by every eval limiter.
 *
 * A line has a limit and any number of lanes. Each lane queues its own work
 * first in, first out; when a slot frees, the lanes take turns, so a lane that
 * joined late is not starved behind one that queued everything up front. A
 * single-lane line is a plain FIFO limiter (`createConcurrencyLimiter`).
 *
 * Work that is still queued when its signal aborts never gets a slot: it is
 * removed and rejects with the signal's reason. Work that holds a slot keeps it
 * until it settles (`admit`) or its release is called (`acquire`); aborting is
 * the work's own business once it has started.
 *
 * Admission is synchronous: `admit` starts the work inside the call when a slot
 * is free, which is the timing every existing caller was written against.
 */

/** Rejects queued work on a lane that left its line. */
export class AdmissionLaneLeftError extends Error {
  constructor() {
    super("This work was still queued when its run finished.");
    this.name = "AdmissionLaneLeftError";
  }
}

export interface AdmissionLane {
  /** Runs `work` in a slot and releases the slot when `work` settles. */
  admit<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** Waits for a slot and returns its release; extra calls do nothing. */
  acquire(signal?: AbortSignal): Promise<() => void>;
  /** Mark one slot holder as waiting downstream without surrendering its slot. */
  suspend(): () => void;
  /** True when all remaining work is queued or suspended. */
  isWaiting(): boolean;
  /** Called whenever `isWaiting()` changes; returns an unsubscribe. */
  onWaitingChange(listener: (waiting: boolean) => void): () => void;
  /** Leaves the line: queued work rejects; held slots stay until released. */
  leave(): void;
}

export interface AdmissionLine {
  join(): AdmissionLane;
  /** Lowers the limit, never raises it. */
  lowerLimit(limit: number): void;
}

type Waiter = {
  grant: (release: () => void) => void;
  reject: (reason: unknown) => void;
};

type LaneState = {
  queue: Waiter[];
  held: number;
  suspended: number;
  waiting: boolean;
  left: boolean;
  listeners: Set<(waiting: boolean) => void>;
};

/** A positive whole limit; below 1 (or NaN) means 1, Infinity stays. */
function normalizeLimit(limit: number): number {
  return limit >= 1 ? Math.floor(limit) : 1;
}

export function createAdmissionLine(initialLimit: number): AdmissionLine {
  let limit = normalizeLimit(initialLimit);
  let held = 0;
  const lanes: LaneState[] = [];
  let cursor = 0;

  const notify = (lane: LaneState) => {
    const waiting =
      (lane.queue.length > 0 || lane.suspended > 0) &&
      lane.held === lane.suspended;
    if (waiting === lane.waiting) return;
    lane.waiting = waiting;
    for (const listener of lane.listeners) listener(waiting);
  };

  const nextLane = (): LaneState | undefined => {
    for (let step = 0; step < lanes.length; step++) {
      const index = (cursor + step) % lanes.length;
      if (lanes[index].queue.length > 0) {
        cursor = (index + 1) % lanes.length;
        return lanes[index];
      }
    }
    return undefined;
  };

  const releaseFor = (lane: LaneState) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held--;
      lane.held--;
      notify(lane);
      pump();
    };
  };

  const pump = () => {
    while (held < limit) {
      const lane = nextLane();
      if (!lane) return;
      const waiter = lane.queue.shift()!;
      held++;
      lane.held++;
      notify(lane);
      waiter.grant(releaseFor(lane));
    }
  };

  const enqueue = (
    lane: LaneState,
    signal: AbortSignal | undefined,
    onGrant: (release: () => void) => void,
    onReject: (reason: unknown) => void,
  ) => {
    if (lane.left) return onReject(new AdmissionLaneLeftError());
    if (signal?.aborted) return onReject(signal.reason);
    const onAbort = () => {
      const index = lane.queue.indexOf(waiter);
      if (index === -1) return;
      lane.queue.splice(index, 1);
      notify(lane);
      waiter.reject(signal?.reason);
    };
    const waiter: Waiter = {
      grant: (release) => {
        signal?.removeEventListener("abort", onAbort);
        onGrant(release);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", onAbort);
        onReject(reason);
      },
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    lane.queue.push(waiter);
    notify(lane);
    pump();
  };

  const join = (): AdmissionLane => {
    const lane: LaneState = {
      queue: [],
      held: 0,
      suspended: 0,
      waiting: false,
      left: false,
      listeners: new Set(),
    };
    lanes.push(lane);
    return {
      admit: <T>(work: () => Promise<T>, signal?: AbortSignal) =>
        new Promise<T>((resolve, reject) =>
          enqueue(
            lane,
            signal,
            (release) => {
              let running: Promise<T>;
              try {
                running = work();
              } catch (error) {
                reject(error);
                release();
                return;
              }
              running.then(
                (value) => {
                  resolve(value);
                  release();
                },
                (error: unknown) => {
                  reject(error);
                  release();
                },
              );
            },
            reject,
          ),
        ),
      acquire: (signal?: AbortSignal) =>
        new Promise<() => void>((resolve, reject) =>
          enqueue(lane, signal, resolve, reject),
        ),
      suspend: () => {
        lane.suspended++;
        notify(lane);
        let resumed = false;
        return () => {
          if (resumed) return;
          resumed = true;
          lane.suspended--;
          notify(lane);
        };
      },
      isWaiting: () => lane.waiting,
      onWaitingChange: (listener) => {
        lane.listeners.add(listener);
        return () => lane.listeners.delete(listener);
      },
      leave: () => {
        if (lane.left) return;
        lane.left = true;
        const index = lanes.indexOf(lane);
        lanes.splice(index, 1);
        if (index < cursor) cursor--;
        if (cursor >= lanes.length) cursor = 0;
        const queued = lane.queue.splice(0);
        lane.listeners.clear();
        for (const waiter of queued) waiter.reject(new AdmissionLaneLeftError());
      },
    };
  };

  return {
    join,
    lowerLimit: (next) => {
      limit = Math.min(limit, normalizeLimit(next));
    },
  };
}
