import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_TIMEOUT_MS, startSignInTimeout } from "../sign-in-timeout";

describe("startSignInTimeout", () => {
  // Fake timers do not drive AbortSignal.timeout, so the test fires it.
  let elapse: () => void;
  let onTimeout: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const clock = new AbortController();
    elapse = () => clock.abort();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(clock.signal);
    onTimeout = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ends a sign-in still waiting after 10 minutes", () => {
    startSignInTimeout(onTimeout);

    expect(AbortSignal.timeout).toHaveBeenCalledWith(SIGN_IN_TIMEOUT_MS);
    expect(onTimeout).not.toHaveBeenCalled();
    elapse();
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("does nothing once the clock is stopped", () => {
    const stop = startSignInTimeout(onTimeout);
    stop();

    elapse();
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
