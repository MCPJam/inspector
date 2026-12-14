import { describe, expect, it } from "vitest";
import {
  AdmissionLaneLeftError,
  createAdmissionLine,
} from "../admission-line";

/** A unit of work the test settles by hand. */
function gate<T = void>() {
  let open!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const done = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { done, open, fail };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createAdmissionLine", () => {
  it("starts work inside the call when a slot is free", () => {
    const lane = createAdmissionLine(1).join();
    let started = false;
    void lane.admit(async () => {
      started = true;
    });
    expect(started).toBe(true);
  });

  it("keeps first-in, first-out order within one lane", async () => {
    const lane = createAdmissionLine(1).join();
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2, 3].map((i) =>
        lane.admit(async () => {
          order.push(i);
          await flush();
        }),
      ),
    );
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it("never admits more than the limit across lanes", async () => {
    const line = createAdmissionLine(2);
    const lanes = [line.join(), line.join(), line.join()];
    let active = 0;
    let peak = 0;
    await Promise.all(
      lanes.flatMap((lane) =>
        [0, 1, 2].map(() =>
          lane.admit(async () => {
            active++;
            peak = Math.max(peak, active);
            await flush();
            active--;
          }),
        ),
      ),
    );
    expect(peak).toBe(2);
  });

  it("lets lanes take turns when a slot frees", async () => {
    const line = createAdmissionLine(1);
    const a = line.join();
    const b = line.join();
    const order: string[] = [];
    const run = (lane: typeof a, name: string) =>
      lane.admit(async () => {
        order.push(name);
        await flush();
      });
    await Promise.all([
      run(a, "A1"),
      run(a, "A2"),
      run(a, "A3"),
      run(b, "B1"),
      run(b, "B2"),
    ]);
    expect(order).toEqual(["A1", "B1", "A2", "B2", "A3"]);
  });

  it("never starts queued work after its signal aborts", async () => {
    const lane = createAdmissionLine(1).join();
    const first = gate();
    const controller = new AbortController();
    let queuedStarted = false;
    const running = lane.admit(() => first.done);
    const queued = lane.admit(async () => {
      queuedStarted = true;
    }, controller.signal);
    const reason = new Error("run cancelled");
    controller.abort(reason);
    await expect(queued).rejects.toBe(reason);
    first.open();
    await running;
    await flush();
    expect(queuedStarted).toBe(false);
  });

  it("rejects at once when the signal is already aborted", async () => {
    const lane = createAdmissionLine(1).join();
    const controller = new AbortController();
    controller.abort(new Error("already stopped"));
    await expect(lane.admit(async () => "x", controller.signal)).rejects.toThrow(
      "already stopped",
    );
  });

  it("releases the slot when work rejects or throws", async () => {
    const lane = createAdmissionLine(1).join();
    await expect(
      lane.admit(async () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    await expect(
      lane.admit(() => {
        throw new Error("sync boom");
      }),
    ).rejects.toThrow("sync boom");
    await expect(lane.admit(async () => "ok")).resolves.toBe("ok");
  });

  it("hands out a release that only counts once", async () => {
    const lane = createAdmissionLine(1).join();
    const release = await lane.acquire();
    const next = lane.acquire();
    release();
    release();
    const second = await next;
    let thirdGranted = false;
    void lane.acquire().then(() => {
      thirdGranted = true;
    });
    await flush();
    expect(thirdGranted).toBe(false);
    second();
    await flush();
    expect(thirdGranted).toBe(true);
  });

  it("reports when a lane waits with nothing admitted", async () => {
    const line = createAdmissionLine(1);
    const a = line.join();
    const b = line.join();
    const changes: boolean[] = [];
    b.onWaitingChange((waiting) => changes.push(waiting));
    const first = gate();
    const aRun = a.admit(() => first.done);
    const bRun = b.admit(async () => undefined);
    expect(b.isWaiting()).toBe(true);
    expect(a.isWaiting()).toBe(false);
    first.open();
    await Promise.all([aRun, bRun]);
    expect(b.isWaiting()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("rejects queued work when its lane leaves", async () => {
    const line = createAdmissionLine(1);
    const a = line.join();
    const b = line.join();
    const first = gate();
    const aRun = a.admit(() => first.done);
    const bQueued = b.admit(async () => "never");
    b.leave();
    await expect(bQueued).rejects.toBeInstanceOf(AdmissionLaneLeftError);
    first.open();
    await aRun;
  });

  it("lowers the limit but never raises it", async () => {
    const line = createAdmissionLine(3);
    line.lowerLimit(1);
    line.lowerLimit(5);
    const lane = line.join();
    let active = 0;
    let peak = 0;
    await Promise.all(
      [0, 1, 2].map(() =>
        lane.admit(async () => {
          active++;
          peak = Math.max(peak, active);
          await flush();
          active--;
        }),
      ),
    );
    expect(peak).toBe(1);
  });

  it("treats a limit below 1 as 1 and Infinity as no queue", async () => {
    const one = createAdmissionLine(0).join();
    const first = gate();
    void one.admit(() => first.done);
    let second = false;
    void one.admit(async () => {
      second = true;
    });
    expect(second).toBe(false);
    first.open();

    const open = createAdmissionLine(Number.POSITIVE_INFINITY).join();
    let started = 0;
    for (let i = 0; i < 50; i++) {
      void open.admit(() => {
        started++;
        return new Promise<void>(() => undefined);
      });
    }
    expect(open.isWaiting()).toBe(false);
    expect(started).toBe(50);
  });
});
