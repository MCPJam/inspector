/**
 * Creating a signed-in user's account on their first API request: one backend
 * call per user, not one per request, and a failure never stops the request.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_READY_TTL_MS,
  ACCOUNT_RETRY_AFTER_MS,
  ensureSignedInAccount,
  resetSignedInAccountsForTests,
  type SignedInAccountDeps,
} from "../signed-in-account.js";

const CREATED = { userId: "u1", created: true, promotedFromGuest: false };
const EXISTING = { userId: "u1", created: false, promotedFromGuest: false };

function deps(
  ensure: SignedInAccountDeps["ensure"],
  clock = { now: 1_000 },
  timeoutMs = 5_000,
): SignedInAccountDeps & { clock: { now: number } } {
  return { ensure, now: () => clock.now, timeoutMs, clock };
}

beforeEach(() => {
  resetSignedInAccountsForTests();
  vi.useRealTimers();
});

describe("ensureSignedInAccount", () => {
  it("creates the account with the caller's bearer, then stops asking", async () => {
    const ensure = vi.fn().mockResolvedValue(CREATED);
    const d = deps(ensure);

    expect(await ensureSignedInAccount("user_a", "tok-1", d)).toEqual({
      kind: "created",
    });
    expect(ensure).toHaveBeenCalledWith("tok-1");

    // A refreshed token for the same user is the same account.
    expect(await ensureSignedInAccount("user_a", "tok-2", d)).toEqual({
      kind: "ready",
    });
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("reports an existing account as ready", async () => {
    const d = deps(vi.fn().mockResolvedValue(EXISTING));
    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "ready",
    });
  });

  it("makes one call for concurrent requests, and only the first reports the creation", async () => {
    let finish: (value: unknown) => void = () => {};
    const ensure = vi.fn(
      () => new Promise<unknown>((resolve) => (finish = resolve)),
    );
    const d = deps(ensure);

    const first = ensureSignedInAccount("user_a", "tok", d);
    const second = ensureSignedInAccount("user_a", "tok", d);
    finish(CREATED);

    expect(await first).toEqual({ kind: "created" });
    expect(await second).toEqual({ kind: "ready" });
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("keeps users apart", async () => {
    const ensure = vi.fn().mockResolvedValue(CREATED);
    const d = deps(ensure);
    await ensureSignedInAccount("user_a", "tok-a", d);
    await ensureSignedInAccount("user_b", "tok-b", d);
    expect(ensure.mock.calls).toEqual([["tok-a"], ["tok-b"]]);
  });

  it("reports a refusal with its error, then waits before trying again", async () => {
    const refusal = new Error("Server Error");
    const ensure = vi
      .fn()
      .mockRejectedValueOnce(refusal)
      .mockResolvedValueOnce(CREATED);
    const d = deps(ensure);

    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "failed",
      reason: "refused",
      error: refusal,
    });
    // Within the window nothing is tried, and the failure is not reported again.
    d.clock.now += ACCOUNT_RETRY_AFTER_MS - 1;
    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "skipped",
    });
    expect(ensure).toHaveBeenCalledTimes(1);

    d.clock.now += 1;
    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "created",
    });
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it("treats an answer without an account as a refusal", async () => {
    // `ensureUserWithOutcome` answers null for a signed-out session.
    const d = deps(vi.fn().mockResolvedValue(null));
    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "failed",
      reason: "refused",
    });
  });

  it("checks a confirmed account again after an hour", async () => {
    const ensure = vi.fn().mockResolvedValue(EXISTING);
    const d = deps(ensure);
    await ensureSignedInAccount("user_a", "tok", d);
    d.clock.now += ACCOUNT_READY_TTL_MS;
    await ensureSignedInAccount("user_a", "tok", d);
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it("lets a slow request go on, and keeps the answer that arrives later", async () => {
    vi.useFakeTimers();
    let finish: (value: unknown) => void = () => {};
    const ensure = vi.fn(
      () => new Promise<unknown>((resolve) => (finish = resolve)),
    );
    const d = deps(ensure, { now: 1_000 }, 50);

    const slow = ensureSignedInAccount("user_a", "tok", d);
    await vi.advanceTimersByTimeAsync(50);
    expect(await slow).toEqual({ kind: "failed", reason: "timeout" });

    finish(CREATED);
    await vi.runAllTimersAsync();
    expect(await ensureSignedInAccount("user_a", "tok", d)).toEqual({
      kind: "ready",
    });
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a backend", async () => {
    expect(await ensureSignedInAccount("user_a", "tok", null)).toEqual({
      kind: "skipped",
    });
  });
});
