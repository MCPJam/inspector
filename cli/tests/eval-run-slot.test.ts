import assert from "node:assert/strict";
import test from "node:test";
import timers from "node:timers/promises";
import { PlatformApiError } from "@mcpjam/sdk/platform";
import { waitForRunSlot } from "../src/lib/eval-run-slot.js";

test("slot retries stop at 30 minutes, even when the last sleep runs late", async (t) => {
  let elapsed = 0;
  const delays: number[] = [];
  t.mock.method(Date, "now", () => elapsed);
  t.mock.method(timers, "setTimeout", async (ms: number) => {
    delays.push(ms);
    elapsed += ms;
    if (elapsed >= 1_800_000) elapsed += 1;
  });
  const resetDeadline = t.mock.fn();
  const launch = waitForRunSlot({
    signal: new AbortController().signal,
    resetDeadline,
  });
  const create = t.mock.fn(async () => {
    throw new PlatformApiError("At capacity", "RATE_LIMITED", {
      status: 429,
      details: { reason: "CONCURRENT_RUN_LIMIT" },
    });
  });
  await assert.rejects(launch(create), /Timed out after 30 minutes/);
  assert.equal(resetDeadline.mock.callCount(), 1);
  assert.equal(resetDeadline.mock.calls[0].arguments[0], 1_800_000);
  assert.equal(elapsed, 1_800_001);
  assert.equal(create.mock.callCount(), delays.length);
  assert.ok(delays[0] >= 13_500 && delays[0] <= 16_500);
  assert.ok(delays[1] >= 27_000 && delays[1] <= 33_000);
  assert.ok(delays.every((ms) => ms > 0 && ms <= 120_000));
});

test("other 429s, other statuses and transport errors pass through unchanged", async (t) => {
  const resetDeadline = t.mock.fn();
  const launch = waitForRunSlot({
    signal: new AbortController().signal,
    resetDeadline,
  });
  for (const error of [
    new PlatformApiError("Slow down", "RATE_LIMITED", { status: 429 }),
    new PlatformApiError("Daily quota", "RATE_LIMITED", {
      status: 429,
      details: { reason: "DAILY_LIMIT" },
    }),
    new PlatformApiError("Server error", "INTERNAL_ERROR", {
      status: 500,
      details: { reason: "CONCURRENT_RUN_LIMIT" },
    }),
    new Error("Connection closed"),
  ]) {
    const create = t.mock.fn(async () => {
      throw error;
    });
    await assert.rejects(launch(create), (actual) => actual === error);
    assert.equal(create.mock.callCount(), 1);
  }
  assert.equal(resetDeadline.mock.callCount(), 0);
});
