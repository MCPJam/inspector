import { describe, expect, it } from "vitest";
import {
  headerMismatchAwaitsRuling,
  markAwaitingRuling,
  subscriptionAckAwaitsRuling,
} from "../../src/mcp-conformance/checks/awaiting-ruling.js";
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

function awaits(messages: Array<Record<string, unknown>>): boolean {
  const ackIndex = messages.findIndex((entry) => entry.method === ACK);
  const change = messages.findIndex((entry) => entry.method === CHANGE);
  return subscriptionAckAwaitsRuling(
    observed(messages),
    ackIndex,
    change === -1 ? undefined : change
  );
}

describe("PVH-A1: which answers await the ruling", () => {
  it.each([
    [400, -32022, true],
    [400, -32020, false],
    [400, -32602, false],
    [400, undefined, false],
    [200, -32022, false],
  ])("HTTP %s with %s → %s", (status, code, expected) => {
    expect(headerMismatchAwaitsRuling(status, code)).toBe(expected);
  });
});

describe("SUB-A1: which streams await the ruling", () => {
  it("a log tagged with the subscription before the acknowledgement", () => {
    expect(
      awaits([message("notifications/message"), message(ACK), message(CHANGE)])
    ).toBe(true);
  });

  it("the same, with the id stamped as a string", () => {
    expect(awaits([message("notifications/progress", "7"), message(ACK)])).toBe(
      true
    );
  });

  it("not an untagged message before the acknowledgement: it carries no subscription ID", () => {
    expect(awaits([untagged("notifications/message"), message(ACK)])).toBe(
      false
    );
  });

  it("not a message tagged with another subscription", () => {
    expect(awaits([message("notifications/message", 8), message(ACK)])).toBe(
      false
    );
  });

  it("not a change notification before the acknowledgement: both readings fail it", () => {
    expect(
      awaits([message("notifications/message"), message(CHANGE), message(ACK)])
    ).toBe(false);
  });

  it("not a stream with no acknowledgement", () => {
    expect(awaits([message("notifications/message"), message(CHANGE)])).toBe(
      false
    );
  });

  it("not an acknowledgement first", () => {
    expect(awaits([message(ACK), message("notifications/message")])).toBe(
      false
    );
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
