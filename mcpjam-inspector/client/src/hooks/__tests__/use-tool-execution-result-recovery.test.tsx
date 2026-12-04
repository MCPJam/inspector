import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToolExecutionResultRecovery } from "../use-tool-execution-result-recovery";
import { WebApiError } from "@/lib/apis/web/base";

const { getResult } = vi.hoisted(() => ({ getResult: vi.fn() }));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  getToolExecutionResultApi: (...args: unknown[]) => getResult(...args),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("useToolExecutionResultRecovery", () => {
  beforeEach(() => {
    getResult.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-reads once when completion is notified during a pending read", async () => {
    const firstRead = deferred<{ status: "pending" }>();
    const completed = {
      status: "completed",
      result: { content: [{ type: "text", text: "done" }] },
      durationMs: 12,
    };
    getResult
      .mockReturnValueOnce(firstRead.promise)
      .mockResolvedValueOnce(completed);
    const handler = vi.fn();
    const handlerRef = { current: handler };
    const execution = {
      executionId: "execution-1",
      requestId: "request-1",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none" as const,
      toolName: "book_table",
      scope: "scope-1",
    };
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery(handlerRef),
    );

    act(() => result.current.trackExecution(execution));
    const initialSubscription = new AbortController();
    let initialRead!: Promise<void>;
    act(() => {
      initialRead = result.current.retrieve(
        "execution-1",
        initialSubscription.signal,
      );
    });
    const notification = new AbortController();
    act(() =>
      result.current.retrieveAfterNotification("execution-1", notification.signal),
    );

    expect(getResult).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstRead.resolve({ status: "pending" });
      await initialRead;
    });

    expect(getResult).toHaveBeenCalledTimes(2);
    expect(getResult).toHaveBeenNthCalledWith(
      1,
      "execution-1",
      expect.any(AbortSignal),
    );
    expect(getResult).toHaveBeenNthCalledWith(
      2,
      "execution-1",
      expect.any(AbortSignal),
    );
    expect(handler).toHaveBeenCalledWith(execution, completed);
    expect(result.current.pendingCount).toBe(0);
  });

  it("moves an in-flight read to the current subscription after reconnect", async () => {
    const firstRead = deferred<{ status: "pending" }>();
    const completed = {
      status: "completed" as const,
      result: { content: [{ type: "text", text: "done" }] },
    };
    const secondRead = deferred<typeof completed>();
    getResult.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(secondRead.promise);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    act(() =>
      result.current.trackExecution({
        executionId: "execution-reconnect",
        requestId: "request-reconnect",
        executionGeneration: 1,
        serverId: "server-1",
        tasksWire: "none",
        toolName: "book_table",
      }),
    );

    const previousSubscription = new AbortController();
    let firstRequest!: Promise<void>;
    act(() => {
      firstRequest = result.current.retrieve(
        "execution-reconnect",
        previousSubscription.signal,
        true,
      );
    });
    previousSubscription.abort();
    const currentSubscription = new AbortController();
    act(() => {
      void result.current.retrieve(
        "execution-reconnect",
        currentSubscription.signal,
      );
    });
    expect(getResult).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstRead.resolve({ status: "pending" });
      await Promise.resolve();
    });

    expect(getResult).toHaveBeenCalledTimes(2);
    expect((getResult.mock.calls[1][1] as AbortSignal).aborted).toBe(false);
    await act(async () => {
      secondRead.resolve(completed);
      await firstRequest;
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("continues with a replacement request after a completion arrives during the old read", async () => {
    const previousRead = deferred<{ status: "pending" }>();
    const completed = {
      status: "completed" as const,
      result: { content: [{ type: "text" as const, text: "replacement result" }] },
    };
    const replacementRead = deferred<typeof completed>();
    getResult
      .mockReturnValueOnce(previousRead.promise)
      .mockReturnValueOnce(replacementRead.promise);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    const previousExecution = {
      executionId: "execution-replaced",
      requestId: "request-a",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none" as const,
      toolName: "book_table",
    };
    const replacementExecution = {
      ...previousExecution,
      requestId: "request-b",
    };

    act(() => result.current.trackExecution(previousExecution));
    const previousSubscription = new AbortController();
    let previousRequest!: Promise<void>;
    act(() => {
      previousRequest = result.current.retrieve(
        previousExecution.executionId,
        previousSubscription.signal,
      );
    });
    const previousReadSignal = getResult.mock.calls[0][1] as AbortSignal;

    act(() => result.current.trackExecution(replacementExecution));
    expect(previousReadSignal.aborted).toBe(true);
    const replacementSubscription = new AbortController();
    act(() =>
      result.current.retrieveAfterNotification(
        replacementExecution.executionId,
        replacementSubscription.signal,
      ),
    );
    expect(getResult).toHaveBeenCalledTimes(1);

    await act(async () => {
      previousRead.resolve({ status: "pending" });
      await Promise.resolve();
    });
    await waitFor(() => expect(getResult).toHaveBeenCalledTimes(2));
    expect((getResult.mock.calls[1][1] as AbortSignal).aborted).toBe(false);

    await act(async () => {
      replacementRead.resolve(completed);
      await previousRequest;
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(replacementExecution, completed);
  });

  it("requires a live subscription and suppresses delivery after cleanup", async () => {
    const completed = {
      status: "completed" as const,
      result: { content: [{ type: "text", text: "done" }] },
    };
    const read = deferred<typeof completed>();
    getResult.mockReturnValueOnce(read.promise);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    act(() =>
      result.current.trackExecution({
        executionId: "execution-cleanup",
        requestId: "request-cleanup",
        executionGeneration: 1,
        serverId: "server-1",
        tasksWire: "none",
        toolName: "book_table",
      }),
    );

    act(() => result.current.retrievePending());
    expect(getResult).not.toHaveBeenCalled();

    const subscription = new AbortController();
    let request!: Promise<void>;
    act(() => {
      request = result.current.retrieve(
        "execution-cleanup",
        subscription.signal,
      );
    });
    expect(getResult).toHaveBeenCalledTimes(1);
    const readSignal = getResult.mock.calls[0][1] as AbortSignal;
    subscription.abort();
    expect(readSignal.aborted).toBe(true);
    await act(async () => {
      read.resolve(completed);
      await request;
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("retries only the result GET after one completion notification", async () => {
    vi.useFakeTimers();
    const completed = {
      status: "completed",
      result: { content: [{ type: "text", text: "done" }] },
      durationMs: 12,
    };
    getResult
      .mockRejectedValueOnce(new WebApiError(503, null, "unavailable"))
      .mockResolvedValueOnce(completed);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );

    act(() => result.current.trackExecution({
      executionId: "execution-retry",
      requestId: "request-retry",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none",
      toolName: "book_table",
    }));
    const notification = new AbortController();
    act(() =>
      result.current.retrieveAfterNotification("execution-retry", notification.signal),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getResult).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(getResult).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ executionId: "execution-retry" }),
      completed,
    );
    expect(result.current.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries a transient result GET after reconnect without a completion event", async () => {
    vi.useFakeTimers();
    const completed = {
      status: "completed" as const,
      result: { content: [{ type: "text" as const, text: "recovered" }] },
    };
    getResult
      .mockRejectedValueOnce(new WebApiError(503, null, "unavailable"))
      .mockResolvedValueOnce(completed);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    const execution = {
      executionId: "execution-reconnect-retry",
      requestId: "request-reconnect-retry",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none" as const,
      toolName: "book_table",
    };
    act(() => result.current.trackExecution(execution));
    const subscription = new AbortController();
    let read!: Promise<void>;
    act(() => {
      read = result.current.retrieve(execution.executionId, subscription.signal);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getResult).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await read;
    });
    expect(getResult).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledWith(execution, completed);
    expect(result.current.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets its retry budget when recovery restarts on the same subscription", async () => {
    vi.useFakeTimers();
    const completed = {
      status: "completed" as const,
      result: { content: [{ type: "text" as const, text: "recovered" }] },
    };
    const unavailable = () => new WebApiError(503, null, "unavailable");
    getResult
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockResolvedValueOnce(completed);
    let resolveDelivery!: () => void;
    const delivered = new Promise<void>((resolve) => {
      resolveDelivery = resolve;
    });
    const handler = vi.fn(() => resolveDelivery());
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    const execution = {
      executionId: "execution-reconnect-after-exhaustion",
      requestId: "request-reconnect-after-exhaustion",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none" as const,
      toolName: "book_table",
    };
    act(() => result.current.trackExecution(execution));
    const firstSubscription = new AbortController();
    let firstCycle!: Promise<void>;
    act(() => {
      firstCycle = result.current.retrieve(
        execution.executionId,
        firstSubscription.signal,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getResult).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(getResult).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(getResult).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
      await firstCycle;
    });
    expect(getResult).toHaveBeenCalledTimes(4);
    expect(result.current.pendingCount).toBe(1);
    expect(handler).not.toHaveBeenCalled();

    act(() => result.current.retrievePending(firstSubscription.signal));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getResult).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await delivered;
    });
    expect(getResult).toHaveBeenCalledTimes(6);
    expect(handler).toHaveBeenCalledWith(execution, completed);
    expect(result.current.pendingCount).toBe(0);
  });

  it("delivers an unavailable result and clears recovery tracking", async () => {
    const unavailable = { status: "result_unavailable" } as const;
    getResult.mockResolvedValueOnce(unavailable);
    const handler = vi.fn();
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery({ current: handler }),
    );
    const execution = {
      executionId: "execution-unavailable",
      requestId: "request-unavailable",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none" as const,
      toolName: "book_table",
    };
    act(() => result.current.trackExecution(execution));
    const subscription = new AbortController();
    let read!: Promise<void>;
    act(() => {
      read = result.current.retrieve(execution.executionId, subscription.signal);
    });
    await act(async () => await read);

    expect(handler).toHaveBeenCalledWith(execution, unavailable);
    expect(result.current.pendingCount).toBe(0);
  });

  it("cancels a scheduled retry on clear and unmount", async () => {
    vi.useFakeTimers();
    getResult.mockRejectedValue(new WebApiError(503, null, "unavailable"));
    const { result, unmount } = renderHook(() =>
      useToolExecutionResultRecovery({ current: vi.fn() }),
    );
    act(() => result.current.trackExecution({
      executionId: "execution-clear",
      requestId: "request-clear",
      executionGeneration: 1,
      serverId: "server-1",
      tasksWire: "none",
      toolName: "book_table",
    }));
    const clearSignal = new AbortController();
    act(() =>
      result.current.retrieveAfterNotification(
        "execution-clear",
        clearSignal.signal,
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);
    act(() => result.current.clearExecution("execution-clear"));
    expect(vi.getTimerCount()).toBe(0);

    act(() => result.current.trackExecution({
      executionId: "execution-unmount",
      requestId: "request-unmount",
      executionGeneration: 2,
      serverId: "server-1",
      tasksWire: "none",
      toolName: "book_table",
    }));
    const unmountSignal = new AbortController();
    act(() =>
      result.current.retrieveAfterNotification("execution-unmount", unmountSignal.signal),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);
    unmountSignal.abort();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getResult).toHaveBeenCalledTimes(2);
  });
});
