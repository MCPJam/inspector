import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apis/web/base";
import { usePlaygroundLocalElicitationQueue } from "../use-playground-local-elicitation";
import type { LocalPlaygroundElicitationRequest } from "@/shared/local-playground-elicitation";

const mockRespond = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-tasks-api", () => ({
  respondToTaskElicitation: mockRespond,
}));

const ownerA = { chatSessionId: "chat-a", turnId: "turn-a", compareId: "lane-a" };
const ownerB = { chatSessionId: "chat-b", turnId: "turn-b", compareId: "lane-b" };
const requestA: LocalPlaygroundElicitationRequest = {
  kind: "request",
  requestId: "local:a",
  message: "A date",
  timestamp: "2027-01-15T00:00:00.000Z",
  owner: ownerA,
};
const requestB: LocalPlaygroundElicitationRequest = {
  ...requestA,
  requestId: "local:b",
  message: "B date",
  owner: ownerB,
};

describe("usePlaygroundLocalElicitationQueue", () => {
  beforeEach(() => mockRespond.mockReset().mockResolvedValue(undefined));

  it("isolates responses and clears only matching owners, including disposed turns", async () => {
    const { result } = renderHook(() => usePlaygroundLocalElicitationQueue());
    act(() => {
      result.current.handleEvent(requestA);
      result.current.handleEvent(requestB);
      result.current.handleEvent(requestA);
    });
    expect(result.current.requests.map(({ requestId }) => requestId)).toEqual([
      "local:a",
      "local:b",
    ]);

    act(() =>
      result.current.handleEvent({
        kind: "completed",
        requestId: requestA.requestId,
        owner: ownerB,
      }),
    );
    expect(result.current.requests.map(({ requestId }) => requestId)).toEqual([
      "local:a",
      "local:b",
    ]);

    await act(async () => result.current.respond(requestA, "accept", {}));
    expect(mockRespond).toHaveBeenCalledWith("local:a", "accept", {}, ownerA);
    expect(result.current.requests.map(({ requestId }) => requestId)).toEqual([
      "local:b",
    ]);

    act(() =>
      result.current.handleEvent({ kind: "turn_disposed", owner: ownerB }),
    );
    expect(result.current.requests).toEqual([]);
  });

  it("removes a late response after the server reports 404", async () => {
    mockRespond.mockRejectedValueOnce(
      new WebApiError(404, null, "Unknown or expired requestId"),
    );
    const { result } = renderHook(() => usePlaygroundLocalElicitationQueue());
    act(() => result.current.handleEvent(requestA));

    await act(async () => {
      await expect(result.current.respond(requestA, "decline")).rejects.toMatchObject({
        status: 404,
      });
    });
    expect(result.current.requests).toEqual([]);
  });
});
