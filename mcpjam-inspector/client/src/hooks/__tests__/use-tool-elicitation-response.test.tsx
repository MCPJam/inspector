import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveElicitation } from "@/components/tools/active-elicitation";
import type { useLogger } from "@/hooks/use-logger";
import { useToolElicitationResponse } from "../use-tool-elicitation-response";

const { respondToElicitation, trackToolCallCompleted } = vi.hoisted(() => ({
  respondToElicitation: vi.fn(),
  trackToolCallCompleted: vi.fn(),
}));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  respondToElicitationApi: (...args: unknown[]) => respondToElicitation(...args),
}));

vi.mock("@/lib/tool-call-telemetry", () => ({
  trackToolCallCompleted: (...args: unknown[]) =>
    trackToolCallCompleted(...args),
}));

const elicitation: ActiveElicitation = {
  executionId: "execution-1",
  requestId: "request-1",
  executionGeneration: 1,
  serverId: "server-1",
  tasksWire: "none",
  toolName: "book_table",
  request: { message: "Choose a date" },
  timestamp: "2026-12-04T00:00:00Z",
};

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as ReturnType<typeof useLogger>;

function renderResponseHook() {
  const activeElicitationRef = { current: elicitation };
  const executionGenerationRef = { current: 1 };
  const handler = vi.fn();
  const clearExecution = vi.fn();
  const setExpired = vi.fn();
  const setError = vi.fn();
  const hook = renderHook(() =>
    useToolElicitationResponse({
      activeElicitationRef,
      executionGenerationRef,
      handlerRef: { current: handler },
      clearExecution,
      setExpired,
      setError,
      logger,
    }),
  );
  return { ...hook, handler, clearExecution, setExpired, setError };
}

describe("useToolElicitationResponse", () => {
  beforeEach(() => {
    respondToElicitation.mockReset();
    trackToolCallCompleted.mockReset();
  });

  it("reports one failed call when the request has expired", async () => {
    respondToElicitation.mockResolvedValueOnce({
      error: "request expired",
      status: 410,
    });
    const { result, handler, setExpired } = renderResponseHook();

    await act(async () => {
      await result.current.respond("accept", { date: "2027-01-15" });
    });

    expect(setExpired).toHaveBeenCalledWith(true);
    expect(handler).not.toHaveBeenCalled();
    expect(trackToolCallCompleted).toHaveBeenCalledExactlyOnceWith({
      source: "tools_tab",
      isError: true,
      toolCallId: "execution-1",
    });
  });

  it("clears recovery after a terminal failure is delivered over HTTP", async () => {
    const response = {
      error: "tool failed after response",
      status: 500,
      terminalExecutionFailure: true,
    };
    respondToElicitation.mockResolvedValueOnce(response);
    const { result, handler, clearExecution } = renderResponseHook();

    await act(async () => {
      await result.current.respond("accept", { date: "2027-01-15" });
    });

    expect(handler).toHaveBeenCalledWith(response, elicitation);
    expect(clearExecution).toHaveBeenCalledExactlyOnceWith("execution-1");
  });

  it("keeps recovery tracked after a transient HTTP failure or network error", async () => {
    const { result, handler, clearExecution, setError } = renderResponseHook();
    respondToElicitation.mockResolvedValueOnce({
      error: "temporarily unavailable",
      status: 503,
    });

    await act(async () => {
      await result.current.respond("accept", { date: "2027-01-15" });
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(clearExecution).not.toHaveBeenCalled();

    handler.mockClear();
    respondToElicitation.mockRejectedValueOnce(new TypeError("network down"));
    await act(async () => {
      await result.current.respond("accept", { date: "2027-01-15" });
    });
    expect(handler).not.toHaveBeenCalled();
    expect(clearExecution).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith("network down");
  });
});
