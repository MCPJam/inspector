import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useCompareRunRequestOwnership } from "../use-compare-run-request-ownership";

describe("useCompareRunRequestOwnership", () => {
  it("cannot stop another tab's exact attempt", () => {
    const owner = renderHook(() => useCompareRunRequestOwnership());
    const observer = renderHook(() => useCompareRunRequestOwnership());
    let controller!: AbortController;
    act(() => {
      const { requestKey, generation } = owner.result.current.begin("compare-A", "model-A");
      controller = owner.result.current.createController(requestKey, generation, "attempt-A");
    });
    expect(observer.result.current.ownedController("compare-A", "model-A", "attempt-A")).toBeUndefined();
    act(() => observer.result.current.stop("compare-A", "model-A", "attempt-A"));
    expect(controller.signal.aborted).toBe(false);
  });

  it("keeps Stop ownership after display invalidation", () => {
    const { result } = renderHook(() => useCompareRunRequestOwnership());
    let request!: { requestKey: string; generation: number };
    let controller!: AbortController;

    act(() => {
      request = result.current.begin("compare-A", "model-A");
      controller = result.current.createController(
        request.requestKey,
        request.generation,
        "attempt-A",
      );
    });
    act(() => result.current.invalidate());

    expect(result.current.isCurrent(request.requestKey, request.generation)).toBe(
      false,
    );
    expect(result.current.ownedController("compare-A", "model-A", "attempt-A")?.controller).toBe(controller);

    act(() => result.current.stop("compare-A", "model-A", "attempt-A"));

    expect(controller.signal.aborted).toBe(true);
    expect(result.current.wasStopped(request.requestKey, request.generation)).toBe(
      true,
    );
  });

  it("invalidates a retry before synchronous abort cleanup runs", () => {
    const { result } = renderHook(() => useCompareRunRequestOwnership());
    let previousRequest!: { requestKey: string; generation: number };
    let previousController!: AbortController;
    let currentDuringAbort = true;
    let nextRequest!: { requestKey: string; generation: number };

    act(() => {
      previousRequest = result.current.begin("compare-A", "model-A");
      previousController = result.current.createController(
        previousRequest.requestKey,
        previousRequest.generation,
        "previous-attempt",
      );
    });
    previousController.signal.addEventListener(
      "abort",
      () => {
        currentDuringAbort = result.current.isCurrent(
          previousRequest.requestKey,
          previousRequest.generation,
        );
        result.current.finish(
          previousRequest.requestKey,
          previousRequest.generation,
          previousController,
        );
      },
      { once: true },
    );

    act(() => {
      nextRequest = result.current.begin("compare-A", "model-A");
    });
    let nextController!: AbortController;
    act(() => {
      nextController = result.current.createController(
        nextRequest.requestKey,
        nextRequest.generation,
        "next-attempt",
      );
    });

    expect(currentDuringAbort).toBe(false);
    expect(result.current.isCurrent(nextRequest.requestKey, nextRequest.generation)).toBe(
      true,
    );
    expect(result.current.ownedController("compare-A", "model-A", "next-attempt")?.controller).toBe(nextController);
    expect(result.current.ownedController("compare-A", "model-A", "previous-attempt")).toBeUndefined();
    act(() => result.current.stop("compare-A", "model-A", "previous-attempt"));
    expect(nextController.signal.aborted).toBe(false);
  });
});
