import { describe, expect, it } from "vitest";
import { markAwaitingRuling } from "../../src/mcp-conformance/checks/awaiting-ruling.js";
import {
  firstTaggedBeforeAck,
  tagMatchesSubscription,
} from "../../src/mcp-conformance/checks/subscription-ack-order.js";
import type { ListenObservation } from "../../src/mcp-conformance/raw-listen.js";
import type { MCPCheckResult } from "../../src/mcp-conformance/types.js";
import { SUBSCRIPTION_ID_META_KEY } from "../../src/mcp-client-manager/subscription-coordinator.js";

const SUBSCRIPTION_ID = 7;
const ACK = "notifications/subscriptions/acknowledged";
const CHANGE = "notifications/tools/list_changed";

function message(
  method: string,
  tag: unknown = SUBSCRIPTION_ID
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    method,
    params: { _meta: { [SUBSCRIPTION_ID_META_KEY]: tag } },
  };
}

function untagged(method: string): Record<string, unknown> {
  return { jsonrpc: "2.0", method, params: {} };
}

function observed(messages: Array<Record<string, unknown>>): ListenObservation {
  return {
    status: 200,
    headers: {},
    contentType: "text/event-stream",
    subscriptionId: SUBSCRIPTION_ID,
    requestedFilter: { toolsListChanged: true },
    outcome: "still-open",
    frames: [],
    messages,
    observedMs: 10,
  };
}

function early(messages: Array<Record<string, unknown>>) {
  return firstTaggedBeforeAck(
    observed(messages),
    messages.findIndex((entry) => entry.method === ACK)
  );
}

describe("SUB-A1 (strict): the first tagged message before the acknowledgement", () => {
  it("finds a log tagged with the subscription before the acknowledgement", () => {
    expect(
      early([message("notifications/message"), message(ACK), message(CHANGE)])
    ).toEqual({ index: 0, method: "notifications/message" });
  });

  it("finds one stamped with the id as a string", () => {
    expect(
      early([message("notifications/progress", "7"), message(ACK)])
    ).toEqual({ index: 0, method: "notifications/progress" });
  });

  it("ignores an untagged message: it carries no subscription ID", () => {
    expect(
      early([untagged("notifications/message"), message(ACK)])
    ).toBeUndefined();
  });

  it("ignores a message tagged with another subscription", () => {
    expect(
      early([message("notifications/message", 8), message(ACK)])
    ).toBeUndefined();
  });

  it("finds a tagged message when no acknowledgement ever arrived: it came first, so the acknowledgement can't be", () => {
    expect(early([message("notifications/message")])).toEqual({
      index: 0,
      method: "notifications/message",
    });
  });

  it("finds nothing on a stream with no acknowledgement and no tagged message", () => {
    expect(early([untagged("notifications/message")])).toBeUndefined();
    expect(early([])).toBeUndefined();
  });

  it("finds nothing when the acknowledgement comes first", () => {
    expect(
      early([message(ACK), message("notifications/message")])
    ).toBeUndefined();
  });
});

describe("tagMatchesSubscription", () => {
  it.each([
    [7, true],
    ["7", true],
    [8, false],
    ["8", false],
    [undefined, false],
    [null, false],
    [true, false],
    [[7], false],
  ])("a tag of %j matches subscription 7: %s", (tag, expected) => {
    expect(tagMatchesSubscription(tag, 7)).toBe(expected);
  });

  it("does not throw on a tag whose conversion to a string would", () => {
    // String({ toString: 0 }) throws a TypeError, and a server chooses this value.
    const hostile: unknown = JSON.parse('{"toString":0}');
    expect(() => String(hostile)).toThrow(TypeError);
    expect(tagMatchesSubscription(hostile, 7)).toBe(false);
  });
});

describe("markAwaitingRuling", () => {
  const failed: MCPCheckResult = {
    id: "modern-protocol-version-header-mismatch",
    category: "protocol",
    title: "t",
    description: "d",
    status: "failed",
    durationMs: 1,
    error: { message: "expected -32020, got -32022" },
    details: { httpStatus: 400 },
  };

  it("keeps the grade and the evidence, and says why the answer is unscored", () => {
    const marked = markAwaitingRuling(
      failed,
      "PVH-A1",
      "The server answered -32022"
    );
    expect(marked.status).toBe("failed");
    expect(marked.awaitingRuling).toBe("PVH-A1");
    expect(marked.error?.message).toBe(
      "expected -32020, got -32022. The server answered -32022. The spec doesn't settle whether that meets the rule (open ruling PVH-A1), so this answer isn't scored until MCPJam rules."
    );
    expect(marked.details).toMatchObject({
      httpStatus: 400,
      awaitingRuling: {
        id: "PVH-A1",
        currentReading: "mismatch-first",
        alternative: "either-code",
        observed: "The server answered -32022",
      },
    });
  });

  it("adds no error to a passed answer", () => {
    const passed: MCPCheckResult = {
      ...failed,
      status: "passed",
      error: undefined,
    };
    const marked = markAwaitingRuling(passed, "SUB-A1", "A log came first");
    expect(marked.status).toBe("passed");
    expect(marked.error).toBeUndefined();
    expect(marked.awaitingRuling).toBe("SUB-A1");
  });
});
