import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useToolExecutionResultRecovery } from "../use-tool-execution-result-recovery";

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
      executionGeneration: 1,
      toolName: "book_table",
      scope: "scope-1",
    };
    const { result } = renderHook(() =>
      useToolExecutionResultRecovery(handlerRef),
    );

    act(() => result.current.trackExecution("execution-1", execution));
    let initialRead!: Promise<void>;
    act(() => {
      initialRead = result.current.retrieve("execution-1");
    });
    act(() => result.current.retrieveAfterNotification("execution-1"));

    expect(getResult).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstRead.resolve({ status: "pending" });
      await initialRead;
    });

    expect(getResult).toHaveBeenCalledTimes(2);
    expect(getResult).toHaveBeenNthCalledWith(1, "execution-1");
    expect(getResult).toHaveBeenNthCalledWith(2, "execution-1");
    expect(handler).toHaveBeenCalledWith(execution, completed);
    expect(result.current.pendingCount).toBe(0);
  });
});
