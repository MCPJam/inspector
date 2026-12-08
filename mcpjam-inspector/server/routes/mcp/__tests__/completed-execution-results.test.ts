import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { InsufficientScopeError } from "@modelcontextprotocol/client";
import {
  MAX_RETAINED_RESULT_BYTES,
  getCompletedExecutionResult,
  registerCompletedExecutionResultRoute,
  serializeTerminalExecutionError,
  storeCompletedExecutionResult,
} from "../completed-execution-results";

const result = {
  ownerSession: "result-cache-test-owner",
  response: {
    status: "failed" as const,
    error: "Tool failed",
    normalized: {} as never,
    durationMs: 1,
  },
  serverId: "server",
  toolName: "tool",
};

function resultWithError(error: string, ownerSession = result.ownerSession) {
  return {
    ...result,
    ownerSession,
    response: { ...result.response, error },
  };
}

describe("completed execution result retention", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires entries lazily without creating retention timers", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    storeCompletedExecutionResult("result-cache-expired", result);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(5 * 60 * 1000);

    expect(
      getCompletedExecutionResult("result-cache-expired", result.ownerSession),
    ).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("evicts oldest entries after the cache cap", () => {
    for (let index = 0; index < 101; index += 1) {
      storeCompletedExecutionResult(`result-cache-cap-${index}`, result);
    }

    expect(
      getCompletedExecutionResult("result-cache-cap-0", result.ownerSession),
    ).toBeNull();
    expect(
      getCompletedExecutionResult("result-cache-cap-100", result.ownerSession),
    ).toMatchObject({ response: { status: "failed" } });
  });

  it("evicts oldest payloads when aggregate serialized bytes exceed the cap", () => {
    const payload = "x".repeat(5 * 1024 * 1024);
    storeCompletedExecutionResult("result-byte-a", resultWithError(payload));
    storeCompletedExecutionResult("result-byte-b", resultWithError(payload));

    expect(getCompletedExecutionResult("result-byte-a", result.ownerSession)).toBeNull();
    expect(getCompletedExecutionResult("result-byte-b", result.ownerSession)).toMatchObject({
      response: { error: payload },
    });
  });

  it("accounts for replacement bytes before evicting another result", () => {
    storeCompletedExecutionResult(
      "result-replace-a",
      resultWithError("a".repeat(5 * 1024 * 1024)),
    );
    storeCompletedExecutionResult(
      "result-replace-b",
      resultWithError("b".repeat(2 * 1024 * 1024)),
    );
    storeCompletedExecutionResult("result-replace-a", resultWithError("small"));
    storeCompletedExecutionResult(
      "result-replace-c",
      resultWithError("c".repeat(4 * 1024 * 1024)),
    );

    expect(getCompletedExecutionResult("result-replace-a", result.ownerSession)).toMatchObject({
      response: { error: "small" },
    });
    expect(getCompletedExecutionResult("result-replace-b", result.ownerSession)).not.toBeNull();
    expect(getCompletedExecutionResult("result-replace-c", result.ownerSession)).not.toBeNull();
  });

  it("releases expired payload bytes before admitting new results", () => {
    vi.useFakeTimers();
    storeCompletedExecutionResult(
      "result-expiry-bytes-a",
      resultWithError("a".repeat(5 * 1024 * 1024)),
    );
    storeCompletedExecutionResult(
      "result-expiry-bytes-b",
      resultWithError("b".repeat(2 * 1024 * 1024)),
    );
    vi.advanceTimersByTime(5 * 60 * 1000);
    storeCompletedExecutionResult(
      "result-expiry-bytes-c",
      resultWithError("c".repeat(5 * 1024 * 1024)),
    );

    expect(
      getCompletedExecutionResult("result-expiry-bytes-c", result.ownerSession),
    ).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns only owner-scoped metadata for an oversized result", async () => {
    const ownerSession = "oversize-owner";
    storeCompletedExecutionResult(
      "result-oversize",
      resultWithError("x".repeat(MAX_RETAINED_RESULT_BYTES + 1), ownerSession),
    );
    const app = new Hono();
    registerCompletedExecutionResultRoute(app, new Map());

    const owner = await app.request("/execution/result-oversize/result", {
      headers: { "X-MCP-Tools-Session": ownerSession },
    });
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({
      status: "result_too_large",
      maxBytes: MAX_RETAINED_RESULT_BYTES,
    });

    const other = await app.request("/execution/result-oversize/result", {
      headers: { "X-MCP-Tools-Session": "another-owner" },
    });
    expect(other.status).toBe(404);
  });

  it("retains insufficient-scope details on a late terminal error", () => {
    const error = new InsufficientScopeError({
      requiredScope: "orders:read",
      resourceMetadataUrl: "https://orders.example/.well-known",
    });

    expect(serializeTerminalExecutionError(error, 12)).toMatchObject({
      status: "failed",
      insufficientScope: {
        requiredScope: "orders:read",
        resourceMetadataUrl: "https://orders.example/.well-known",
      },
    });
  });
});
