import { ConvexHttpClient } from "convex/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withDeadline } from "../../../utils/run-supervisor/deadline.js";
import { createAdmissionLine } from "../admission-line.js";
import { startRunDeadline } from "../case-jobs.js";
import {
  admitSandbox,
  caseAdmission,
  CASE_WAIT_MS,
  CAPACITY_TIMEOUT,
} from "../sandbox-admission.js";

const full = () =>
  Response.json(
    { code: "at_capacity", error: "full" },
    {
      status: 503,
      headers: { "retry-after": "10" },
    },
  );
const grant = () => Response.json({ sandboxId: "box", sandboxRowId: "row" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function fixture(
  runId = "run",
  organizationId = "org",
  lane = createAdmissionLine(2).join(),
  onCapacityWait?: (ms: number) => void,
) {
  const client = new ConvexHttpClient("https://example.convex.cloud");
  const writes = vi.spyOn(client, "action").mockResolvedValue(null);
  const controller = new AbortController();
  const clock = withDeadline(controller.signal, 100, "iteration");
  const admission = caseAdmission(lane, organizationId);
  const launch = () =>
    lane.admit(() =>
      admitSandbox(
        {
          client,
          clock,
          admission,
          bearer: () => "bearer",
          attemptIdFor: () => "current",
        },
        {
          bearer: "bearer",
          runId,
          iterationId: "iteration",
          signal: clock.signal,
        },
        undefined,
        onCapacityWait,
      ),
    );
  return { launch, writes, lane, controller, clock, admission };
}

it("preserves only the unused startup budget across a long capacity queue", async () => {
  const fetch = vi.fn(() => new Promise<Response>(resolve =>
    setTimeout(() => resolve(grant()), 750),
  ));
  for (let i = 0; i < 4; i++) fetch.mockImplementationOnce(async () => full());
  vi.stubGlobal("fetch", fetch);
  let deadline = Date.now() + 2_000;
  const { launch, clock } = fixture("run", "org", undefined, ms => { deadline += ms; });
  const pending = launch();
  await vi.advanceTimersByTimeAsync(40_750);
  expect(await pending).toMatchObject({ ok: true });
  expect(deadline - Date.now()).toBe(1_250);
  clock.dispose();
});

it("waits past 30 minutes for a first box, then shares 30 minutes across later boxes", async () => {
  const started = Date.now();
  let availableAt = started + CASE_WAIT_MS + 10_000;
  vi.stubGlobal("fetch", () => Date.now() < availableAt ? full() : grant());
  const { launch, admission, clock, lane } = fixture();
  const first = launch();
  await vi.advanceTimersByTimeAsync(CASE_WAIT_MS + 10_000);
  expect(await first).toMatchObject({ ok: true });
  expect(admission.remainingMs).toBe(CASE_WAIT_MS);
  expect(clock.remainingMs()).toBe(100);

  availableAt = Date.now() + 10_000;
  const second = launch();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await second).toMatchObject({ ok: true });
  expect(admission.remainingMs).toBe(CASE_WAIT_MS - 10_000);

  availableAt = Infinity;
  const third = launch();
  await vi.advanceTimersByTimeAsync(CASE_WAIT_MS - 10_000);
  expect(await third).toMatchObject({ ok: false, error: CAPACITY_TIMEOUT });
  expect(admission.remainingMs).toBe(0);
  expect(lane.isWaiting()).toBe(false);
  clock.dispose();
});

it("charges uncontended sandbox boot to the run clock", async () => {
  vi.stubGlobal(
    "fetch",
    () => new Promise((resolve) => setTimeout(() => resolve(grant()), 75)),
  );
  const { launch, lane } = fixture();
  const expire = vi.fn();
  const stop = startRunDeadline(lane, 50, expire);
  const pending = launch();
  await vi.advanceTimersByTimeAsync(75);
  await pending;
  expect(expire).toHaveBeenCalledOnce();
  stop();
});

it("pauses the run during later-box backoff when the last active case finishes", async () => {
  const fetch = vi.fn().mockImplementationOnce(full).mockImplementation(grant);
  vi.stubGlobal("fetch", fetch);
  const { launch, writes, lane, clock, admission } = fixture();
  admission.remainingMs = CASE_WAIT_MS;
  const active = await lane.acquire();
  const expire = vi.fn();
  const stop = startRunDeadline(lane, 100, expire);
  const pending = launch();
  await vi.advanceTimersByTimeAsync(50);
  expect(lane.isWaiting()).toBe(false);
  active();
  expect(lane.isWaiting()).toBe(true);
  await vi.advanceTimersByTimeAsync(9950);
  expect(await pending).toMatchObject({ ok: true });
  expect(clock.remainingMs()).toBe(100);
  expect(writes.mock.calls.map(([, args]) => args)).toEqual(
    [true, false].map((waitingForSandbox) => ({
      iterationId: "iteration",
      attemptId: "current",
      status: "running",
      result: "pending",
      metadata: { waitingForSandbox },
    })),
  );
  await vi.advanceTimersByTimeAsync(49);
  expect(expire).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(expire).toHaveBeenCalledOnce();
  stop();
  clock.dispose();
});

it("releases the retry lane before backoff so another run can start", async () => {
  const fetch = vi
    .fn()
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementation(grant);
  vi.stubGlobal("fetch", fetch);
  const first = fixture("first").launch();
  const blocker = fixture("blocker").launch();
  const second = fixture("second").launch();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await second).toMatchObject({ ok: true });
  expect(fetch).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ body: expect.stringContaining("second") }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await first).toMatchObject({ ok: true });
  expect(await blocker).toMatchObject({ ok: true });
});

it("accepts a timely grant even if clearing Queued crosses the deadline", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementationOnce(full).mockImplementation(grant),
  );
  const { launch, admission, writes, clock, lane } = fixture();
  const expire = vi.fn();
  const stop = startRunDeadline(lane, 100, expire);
  admission.remainingMs = 10_010;
  writes
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(null), 500)),
    );
  const pending = launch();
  const granted = expect(pending).resolves.toMatchObject({ ok: true });
  await vi.advanceTimersByTimeAsync(10_500);
  await granted;
  expect(admission.remainingMs).toBe(10);
  expect(clock.remainingMs()).toBe(100);
  expect(expire).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(expire).toHaveBeenCalledOnce();
  expect(clock.firedClock()).toBe("iteration");
  stop();
});

it("releases immediately when cancelled during a delayed queue clear", async () => {
  const fetch = vi.fn().mockImplementationOnce(full).mockImplementation(grant);
  vi.stubGlobal("fetch", fetch);
  const { launch, writes, controller } = fixture();
  writes
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(null), 500)),
    );
  const pending = launch();
  await vi.advanceTimersByTimeAsync(10_010);
  controller.abort(new Error("cancelled"));
  const cancelled = expect(pending).rejects.toThrow("cancelled");
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(500);
  await cancelled;
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("charges lane time to the same budget and never sends an expired retry", async () => {
  const fetch = vi
    .fn()
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementationOnce(full)
    .mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(grant()), 2000)),
    );
  vi.stubGlobal("fetch", fetch);
  const first = fixture("first").launch();
  const blocker = fixture("blocker").launch();
  const other = fixture("second");
  other.admission.remainingMs = 11_000;
  const second = other.launch();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await second).toMatchObject({ ok: false, error: CAPACITY_TIMEOUT });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await first).toMatchObject({ ok: true });
  expect(await blocker).toMatchObject({ ok: true });
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(CASE_WAIT_MS).toBe(30 * 60_000);
});

it("isolates slow boots, rotates runs, and skips cancelled queued retries", async () => {
  const sent: string[] = [];
  let initial = true;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (initial) return full();
    const { runId } = JSON.parse(String(init.body));
    sent.push(runId);
    if (runId === "noisy")
      await new Promise((resolve) => setTimeout(resolve, 1000));
    return grant();
  });
  const lane = createAdmissionLine(8).join();
  const noisy = Array.from({ length: 6 }, () =>
    fixture("noisy", "busy", lane).launch(),
  );
  const cancelled = fixture("cancelled", "busy");
  const waiting = cancelled.launch();
  const sibling = fixture("sibling", "busy").launch();
  const neighbor = fixture("neighbor", "other").launch();
  await vi.advanceTimersByTimeAsync(500);
  initial = false;
  await vi.advanceTimersByTimeAsync(9500);
  expect(sent).toEqual(["noisy", "noisy", "neighbor"]);
  expect(await neighbor).toMatchObject({ ok: true });
  cancelled.controller.abort(new Error("cancelled"));
  await expect(waiting).rejects.toThrow("cancelled");
  await vi.advanceTimersByTimeAsync(1000);
  expect(sent.slice(3)).toContain("sibling");
  await vi.advanceTimersByTimeAsync(3000);
  expect(sent).not.toContain("cancelled");
  expect(await sibling).toMatchObject({ ok: true });
  expect((await Promise.all(noisy)).every((result) => result.ok)).toBe(true);
});

it("cancels backoff without making another request", async () => {
  const fetch = vi.fn(full);
  vi.stubGlobal("fetch", fetch);
  const { launch, controller } = fixture();
  const pending = launch();
  await vi.advanceTimersByTimeAsync(1000);
  controller.abort(new Error("cancelled"));
  await expect(pending).rejects.toThrow("cancelled");
  await vi.advanceTimersByTimeAsync(CASE_WAIT_MS);
  expect(fetch).toHaveBeenCalledOnce();
});

it("releases both late grants rather than starting the cancelled iteration", async () => {
  const { launch, controller } = fixture();
  const pair = Response.json({
    sandboxId: "box",
    sandboxRowId: "row",
    browser: {
      sandboxId: "desktop",
      sandboxRowId: "browser-row",
      runtimeKind: "desktop-browser",
    },
  });
  const fetch = vi
    .fn()
    .mockImplementationOnce(full)
    .mockImplementationOnce(
      (_url, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          setTimeout(() => resolve(pair), 100);
        }),
    )
    .mockImplementation(() => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const pending = launch();
  await vi.advanceTimersByTimeAsync(10_010);
  controller.abort(new Error("cancelled"));
  await expect(pending).rejects.toThrow("cancelled");
  await vi.advanceTimersByTimeAsync(100);
  expect(fetch).toHaveBeenCalledTimes(4);
  for (const sandboxRowId of ["row", "browser-row"]) {
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/sandbox/release"),
      expect.objectContaining({ body: JSON.stringify({ sandboxRowId }) }),
    );
  }
});
