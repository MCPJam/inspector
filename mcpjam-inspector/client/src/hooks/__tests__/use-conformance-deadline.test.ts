import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { itWithClock } from "@/test/clock";
import { useConformanceDeadline } from "../use-conformance-deadline";

describe("shared conformance deadline", () => {
  itWithClock("shares one shrinking budget across suites and expires once", async ({ advance }) => {
    const expire = vi.fn();
    const { result } = renderHook(() => useConformanceDeadline(expire));
    act(() => result.current.start(300));
    const first = result.current.budget();
    expect(first.remainingRunTimeoutMs).toBe(300_000);
    await act(() => advance(100_000));
    const second = result.current.budget();
    expect(second.signal).toBe(first.signal);
    expect(second.remainingRunTimeoutMs).toBe(200_000);
    await act(() => advance(200_000));
    expect(expire).toHaveBeenCalledExactlyOnceWith(
      "Run timed out after 300 seconds",
      300,
    );
    expect(first.signal?.aborted).toBe(true);
  });
  itWithClock("reports the selected limit when setup spent part of it", async ({ advance }) => {
    const expire = vi.fn();
    const { result } = renderHook(() => useConformanceDeadline(expire));
    act(() => result.current.start(10, Date.now() + 2_000));
    const budget = result.current.budget();
    expect(budget.remainingRunTimeoutMs).toBe(2_000);
    act(() => vi.setSystemTime(Date.now() + 2_000));
    expect(result.current.isExpired()).toBe(true);
    expect(budget.signal?.aborted).toBe(true);
    await act(() => advance(10_000));
    expect(expire).toHaveBeenCalledExactlyOnceWith(
      "Run timed out after 10 seconds",
      10,
    );
  });
  itWithClock("cleans up an early completion and unmount", async ({ advance }) => {
    const expire = vi.fn();
    const { result, unmount } = renderHook(() =>
      useConformanceDeadline(expire),
    );
    act(() => result.current.start(1));
    act(() => result.current.clear());
    await act(() => advance(1_000));
    expect(expire).not.toHaveBeenCalled();
    act(() => result.current.start(1));
    const signal = result.current.budget().signal;
    unmount();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  itWithClock("replaces a prior run and defaults an unset limit to 300 seconds", async ({ advance }) => {
    const expire = vi.fn();
    const { result } = renderHook(() => useConformanceDeadline(expire));
    act(() => result.current.start(1));
    const old = result.current.budget().signal;
    act(() => result.current.start(undefined));
    expect(old?.aborted).toBe(true);
    expect(result.current.budget()).toMatchObject({ runTimeoutSeconds: 300, remainingRunTimeoutMs: 300_000 });
    expect(result.current.runTimeoutSeconds).toBe(300);
    await act(() => advance(300_000));
    expect(expire).toHaveBeenCalledExactlyOnceWith(
      "Run timed out after 300 seconds",
      300,
    );
  });
  it.each([0, 301, 1.5, NaN])("rejects invalid timeout %s", (seconds) => {
    const { result } = renderHook(() => useConformanceDeadline(vi.fn()));
    expect(() => act(() => result.current.start(seconds))).toThrow("1 to 300");
  });
});
