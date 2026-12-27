import { afterEach, expect, test, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import {
  AdmissionLaneLeftError,
  createAdmissionLine,
  type AdmissionLane,
} from "../admission-line";
import { startRunDeadline } from "../case-jobs";
import { runIterationPool } from "../iteration-pool";

// Queues are judged after every single event, in any order the events can come:
// a slot is never lost, never handed out twice, and never left idle.

afterEach(() => {
  vi.useRealTimers();
});

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
};

/** `draw.list` stays short; the interesting orders need many events. */
const steps = <T>(draw: Draw, most: number, step: () => T): T[] =>
  Array.from({ length: draw.choice(most) }, step);

type Job = {
  id: number;
  lane: Lane;
  state: "queued" | "held" | "finished";
  abort: AbortController;
  finish: (() => void)[];
  /** What each way of finishing must tell the caller. */
  tells: string[];
  expected?: string;
  outcome?: unknown;
};
type Lane = {
  api: AdmissionLane;
  queue: Job[];
  suspended: (() => void)[];
  left: boolean;
  changes: boolean[];
  /** Lanes that were served since this one began to wait. */
  passedBy: Lane[];
};

test("a line keeps its limit, its order and its turns, whatever happens to it", async () => {
  const report = await checkProperty(
    async (draw) => {
      let limit = draw.pick([1, 2, 3, Number.POSITIVE_INFINITY]);
      const asked = [limit, limit + 0.5, limit === 1 ? 0 : limit];
      const line = createAdmissionLine(draw.pick(asked));
      const lanes: Lane[] = [];
      const jobs: Job[] = [];
      const started: Job[] = [];
      const held = () => jobs.filter((job) => job.state === "held");

      const join = () => {
        const api = line.join();
        const lane: Lane = {
          api,
          queue: [],
          suspended: [],
          left: false,
          changes: [],
          passedBy: [],
        };
        api.onWaitingChange((waiting) => lane.changes.push(waiting));
        lanes.push(lane);
      };

      const add = (lane: Lane, how: "admit" | "acquire" | "throws") => {
        const job: Job = {
          id: jobs.length,
          lane,
          state: "queued",
          abort: new AbortController(),
          finish: [],
          tells: how === "acquire" ? ["slot"] : ["done", "Error: failed"],
        };
        const work = deferred<string>();
        jobs.push(job);
        lane.queue.push(job);
        const result =
          how === "acquire"
            ? lane.api.acquire(job.abort.signal).then((release) => {
                started.push(job);
                job.outcome = "slot";
                // A release that is called again must not free a second slot.
                job.finish = [() => (release(), release())];
              })
            : lane.api.admit(() => {
                started.push(job);
                if (how === "throws") throw new Error("before it began");
                job.finish = [
                  () => work.resolve("done"),
                  () => work.reject(new Error("failed")),
                ];
                return work.promise;
              }, job.abort.signal);
        void result.then(
          (value) => (job.outcome = value ?? job.outcome),
          (error: unknown) => (job.outcome = error),
        );
        return how === "throws";
      };

      /** Takes what started since the last event into the model. */
      const absorb = (throws: Set<Job>): string | undefined => {
        for (const job of started.splice(0)) {
          const { lane } = job;
          if (job.state !== "queued" || lane.left)
            return "started removed work";
          if (lane.queue[0] !== job) return "jumped its lane's queue";
          if (held().length >= limit) return "went over the limit";
          lane.queue.shift();
          lane.passedBy = [];
          for (const other of lanes) {
            if (other === lane || other.left || other.queue.length === 0)
              continue;
            if (other.passedBy.includes(lane)) return "a lane lost its turn";
            other.passedBy.push(lane);
          }
          job.state = throws.has(job) ? "finished" : "held";
          if (throws.has(job)) job.expected = "Error: before it began";
        }
      };

      for (let count = draw.choice(3); count >= 0; count -= 1) join();
      const throws = new Set<Job>();
      const events = steps(draw, 24, () => {
        const event = draw.pick([
          "add",
          "add",
          "add",
          "finish",
          "finish",
          "abort",
          "join",
          "leave",
          "lower",
          "suspend",
          "resume",
        ]);
        return { event, at: draw.choice(11), way: draw.choice(3) };
      });
      for (const { event, at, way } of events) {
        const live = lanes.filter((lane) => !lane.left);
        const lane = lanes[at % lanes.length]!;
        const queued = jobs.filter((job) => job.state === "queued");
        if (event === "join" && lanes.length < 4) join();
        if (event === "add") {
          const how = (["admit", "admit", "acquire", "throws"] as const)[way]!;
          const aborted = at === 11;
          if (lane.left) {
            const late = lane.api.admit(async () =>
              draw.saw("ran after leaving"),
            );
            await expect(late).rejects.toBeInstanceOf(AdmissionLaneLeftError);
          } else if (aborted) {
            const stopped = AbortSignal.abort("already stopped");
            const late = lane.api.admit(
              async () => draw.saw("ran aborted"),
              stopped,
            );
            await expect(late).rejects.toBe("already stopped");
          } else if (add(lane, how)) throws.add(jobs.at(-1)!);
        }
        if (event === "finish" && held().length > 0) {
          const job = held()[at % held().length]!;
          job.state = "finished";
          job.finish[way % job.finish.length]!();
          job.expected = job.tells[way % job.finish.length];
        }
        if (event === "abort" && jobs.length > 0) {
          const job = jobs[at % jobs.length]!;
          job.abort.abort(`stopped ${job.id}`);
          if (queued.includes(job)) {
            job.state = "finished";
            job.lane.queue.splice(job.lane.queue.indexOf(job), 1);
            if (job.lane.queue.length === 0) job.lane.passedBy = [];
            await settle();
            if (job.outcome !== `stopped ${job.id}`)
              return "abort was not told";
            draw.saw("aborted while queued");
          }
        }
        if (event === "leave" && live.length > 1) {
          lane.left = true;
          lane.api.leave();
          await settle();
          for (const job of lane.queue.splice(0)) {
            job.state = "finished";
            draw.saw("left while queued");
            if (!(job.outcome instanceof AdmissionLaneLeftError))
              return "leaving was not told";
          }
        }
        if (event === "lower") {
          const next = [0, 1, 2, 9][way]!;
          line.lowerLimit(next);
          limit = Math.min(limit, Math.max(1, next));
        }
        const holding = held().filter((job) => job.lane === lane).length;
        if (event === "suspend" && lane.suspended.length < holding) {
          lane.suspended.push(lane.api.suspend());
        }
        if (event === "resume" && lane.suspended.length > 0) {
          const resume = lane.suspended.pop()!;
          resume();
          resume();
        }
        await settle();
        draw.note(`${event} ${at} ${way}: ${held().length} of ${limit}`);
        const broke = absorb(throws);
        if (broke) return broke;
        for (const { expected, outcome } of jobs) {
          if (expected !== undefined && String(outcome) !== expected)
            return `the caller was told ${String(outcome)}, not ${expected}`;
        }
        const waitingLanes = lanes.filter(
          ({ left, queue }) => !left && queue.length,
        );
        if (waitingLanes.length > 0) draw.saw("queued");
        if (waitingLanes.length > 1) draw.saw("lanes compete");
        if (waitingLanes.length > 0 && held().length < limit)
          return "idle slot";
        for (const one of lanes.filter(({ left }) => !left)) {
          const holds = held().filter((job) => job.lane === one).length;
          const waiting =
            one.queue.length + one.suspended.length > 0 &&
            holds === one.suspended.length;
          if (one.api.isWaiting() !== waiting) return "wrong about waiting";
          if (one.changes.some((value, index) => value !== (index % 2 === 0))) {
            return "told the same thing twice";
          }
          if ((one.changes.at(-1) ?? false) !== waiting) return "did not tell";
        }
      }
    },
    { runs: 6000, seed: 61 },
  );
  expect(report.saw["lanes compete"]).toBeGreaterThan(300);
  expect(report.saw["aborted while queued"]).toBeGreaterThan(100);
  expect(report.saw["left while queued"]).toBeGreaterThan(50);
  expect(report.saw).not.toHaveProperty("ran after leaving");
  expect(report.saw).not.toHaveProperty("ran aborted");
});

test("the turn passes on in order when a lane leaves", async () => {
  const report = await checkProperty(
    async (draw) => {
      const line = createAdmissionLine(1);
      const order: number[] = [];
      let finish = () => {};
      const lanes = [0, 1, 2].map(() => line.join());
      for (const [id, lane] of lanes.entries()) {
        for (let job = 0; job < 3; job += 1) {
          void lane
            .admit(() => {
              order.push(id);
              const work = deferred<void>();
              finish = work.resolve;
              return work.promise;
            })
            .catch(() => draw.saw("dropped"));
        }
      }
      const served = draw.choice(6);
      const leaver = draw.choice(2);
      const next = async () => {
        finish();
        await settle();
      };
      for (let count = 0; count < served; count += 1) await next();
      lanes[leaver]!.leave();
      for (let count = 0; count < 9; count += 1) await next();

      const turns = [0, 1, 2, 0, 1, 2, 0, 1, 2];
      const expected = turns.filter(
        (lane, turn) => turn <= served || lane !== leaver,
      );
      draw.note(`lane ${leaver} left after ${served}: ${order.join(" ")}`);
      if (order.join() !== expected.join()) return "a lane was served early";
    },
    { everyCase: true, maxCases: 21 },
  );
  expect(report.saw.dropped).toBeGreaterThan(10);
});

test("a run's clock counts only the time it is not waiting", async () => {
  vi.useFakeTimers();
  const report = await checkProperty(
    (draw) => {
      let waiting = draw.pick([false, true]);
      const listeners = new Set<(waiting: boolean) => void>();
      const lane: AdmissionLane = {
        ...createAdmissionLine(1).join(),
        isWaiting: () => waiting,
        onWaitingChange: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      let expired = 0;
      const allowed = draw.pick([1, 10, 25]);
      const stop = startRunDeadline(lane, allowed, () => (expired += 1));
      let spent = 0;
      let stopped = false;
      for (const step of steps(draw, 12, () =>
        draw.pick(["time", "time", "flip", "flip", "stop"]),
      )) {
        if (step === "stop") {
          stop();
          stopped = true;
          if (listeners.size > 0) return "still listening";
        } else if (step === "flip") {
          waiting = !waiting;
          for (const listener of listeners) listener(waiting);
        } else {
          const ms = draw.pick([0, 1, 9, 30]);
          vi.advanceTimersByTime(ms);
          if (!waiting && !stopped) spent += ms;
        }
        draw.note(`${step}: spent ${spent} of ${allowed}`);
        const due = spent >= allowed ? 1 : 0;
        if (expired !== due) return `expired ${expired} times`;
        draw.saw(due ? "expired" : stopped ? "stopped" : "running");
      }
      stop();
    },
    { runs: 1500, seed: 62 },
  );
  expect(Object.keys(report.saw)).toHaveLength(3);
});

test("a pool starts iterations in order, and stops starting after a failure", async () => {
  const report = await checkProperty(
    async (draw) => {
      const count = draw.choice(5);
      const limit = draw.pick([1, 2, 3, 2.9, 0, Number.NaN, 9]);
      const slots = Math.max(1, Math.floor(limit) || 1);
      const running = new Map<
        number,
        ReturnType<typeof deferred<string | undefined>>
      >();
      const started: number[] = [];
      const results: string[] = [];
      let firstFailure: string | undefined;
      let outcome: unknown;
      const pool = runIterationPool(count, limit, (index) => {
        started.push(index);
        const work = deferred<string | undefined>();
        running.set(index, work);
        return work.promise;
      });
      void pool.then(
        (value) => (outcome = value),
        (error: unknown) => (outcome = { error }),
      );
      let next = Math.min(slots, count);
      for (;;) {
        await settle();
        if (
          started.join() !== Array.from({ length: next }, (_, i) => i).join()
        ) {
          return `started ${started.join()}, expected the first ${next}`;
        }
        if (running.size === 0) break;
        if (outcome !== undefined) return "ended while work was running";
        const [index, work] = draw.pick([...running]);
        running.delete(index);
        const end = draw.pick(["value", "value", "nothing", "failure"]);
        draw.note(`${index} ends with ${end}`);
        if (end === "failure") {
          work.reject(`failure ${index}`);
          firstFailure ??= `failure ${index}`;
        } else {
          work.resolve(end === "value" ? `result ${index}` : undefined);
          if (end === "value") results.push(`result ${index}`);
        }
        if (firstFailure === undefined && next < count) next += 1;
      }
      const expected = firstFailure ? { error: firstFailure } : results.sort();
      if (JSON.stringify(outcome) !== JSON.stringify(expected))
        return "wrong end";
      draw.saw(firstFailure ? "failed" : "finished");
    },
    { runs: 1500, seed: 63 },
  );
  expect(report.saw.failed).toBeGreaterThan(200);
  expect(report.saw.finished).toBeGreaterThan(200);
});
