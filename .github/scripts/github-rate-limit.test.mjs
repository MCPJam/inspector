import { test } from "node:test";
import assert from "node:assert/strict";
import { rateLimitWaitMs, requestWaitingOutRateLimit, waitOutRateLimits } from "./github-rate-limit.mjs";

const NOW = 1_800_000_000_000;

const httpError = (status, headers = {}, message = "Forbidden") =>
  Object.assign(new Error(message), { status, response: { headers } });

const primaryLimit = (resetSeconds) =>
  httpError(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(resetSeconds) }, "API rate limit exceeded for installation.");

test("a primary rate limit waits until the reset, plus a margin", () => {
  assert.equal(rateLimitWaitMs(primaryLimit(NOW / 1000 + 120), NOW), 125_000);
});

test("a reset already in the past still waits the margin", () => {
  assert.equal(rateLimitWaitMs(primaryLimit(NOW / 1000 - 30), NOW), 5_000);
});

test("a secondary rate limit waits for Retry-After", () => {
  assert.equal(rateLimitWaitMs(httpError(403, { "retry-after": "42" }), NOW), 42_000);
  assert.equal(rateLimitWaitMs(httpError(429, { "retry-after": "7" }), NOW), 7_000);
});

test("a rate-limit message without headers waits a minute", () => {
  assert.equal(rateLimitWaitMs(httpError(403, {}, "API rate limit exceeded"), NOW), 60_000);
});

test("other errors are not rate limits", () => {
  assert.equal(rateLimitWaitMs(httpError(403, { "x-ratelimit-remaining": "4000" }, "Resource not accessible by integration"), NOW), null);
  assert.equal(rateLimitWaitMs(httpError(404), NOW), null);
  assert.equal(rateLimitWaitMs(httpError(500, {}, "rate limit"), NOW), null);
  assert.equal(rateLimitWaitMs(new Error("socket hang up"), NOW), null);
});

function clock() {
  let now = NOW;
  const slept = [];
  return {
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
    slept,
  };
}

test("a rate-limited request is sent again after the reset", async () => {
  const time = clock();
  const errors = [primaryLimit(NOW / 1000 + 60)];
  const sent = [];
  const result = await requestWaitingOutRateLimit(
    async (options) => {
      sent.push(options);
      if (errors.length > 0) throw errors.shift();
      return { data: "ok" };
    },
    { url: "/repos/o/r/actions/runs" },
    { now: time.now, sleep: time.sleep },
  );
  assert.deepEqual(result, { data: "ok" });
  assert.equal(sent.length, 2);
  assert.deepEqual(time.slept, [65_000]);
});

test("any other error is thrown at once", async () => {
  const time = clock();
  const notFound = httpError(404);
  await assert.rejects(
    requestWaitingOutRateLimit(async () => { throw notFound; }, {}, { now: time.now, sleep: time.sleep }),
    (error) => error === notFound,
  );
  assert.deepEqual(time.slept, []);
});

test("a wait that would pass the deadline rethrows the rate limit", async () => {
  const time = clock();
  const limited = primaryLimit(NOW / 1000 + 600);
  await assert.rejects(
    requestWaitingOutRateLimit(async () => { throw limited; }, {}, { deadline: NOW + 60_000, now: time.now, sleep: time.sleep }),
    (error) => error === limited,
  );
  assert.deepEqual(time.slept, []);
});

test("waitOutRateLimits wraps every request the client sends", async () => {
  const time = clock();
  let wrapped = null;
  const github = { hook: { wrap: (name, fn) => { assert.equal(name, "request"); wrapped = fn; } } };
  waitOutRateLimits(github, { now: time.now, sleep: time.sleep });
  let calls = 0;
  const result = await wrapped(async () => {
    calls += 1;
    if (calls === 1) throw httpError(403, { "retry-after": "3" });
    return { data: calls };
  }, {});
  assert.deepEqual(result, { data: 2 });
  assert.deepEqual(time.slept, [3_000]);
});
