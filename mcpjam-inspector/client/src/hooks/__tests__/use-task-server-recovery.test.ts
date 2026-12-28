import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTaskServerRecovery } from "../use-task-server-recovery";

afterEach(() => { vi.useRealTimers(); });

it("retries a lost connection and selects the recovered server once", async () => {
  vi.useFakeTimers();
  const find = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("beta");
  const select = vi.fn();
  const hook = renderHook(() => useTaskServerRecovery(find, select, "alpha"));
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(select).toHaveBeenCalledWith("beta");
  hook.rerender();
  expect(find).toHaveBeenCalledTimes(2);
});

it("stops retrying when the user starts another run", async () => {
  vi.useFakeTimers();
  const find = vi.fn().mockRejectedValue(new Error("offline"));
  const select = vi.fn();
  const hook = renderHook(({ active }) => useTaskServerRecovery(active ? find : undefined, select), {
    initialProps: { active: true },
  });
  await act(() => vi.advanceTimersByTimeAsync(50));
  hook.rerender({ active: false });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(find).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});
