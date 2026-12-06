import { afterEach, describe, expect, it, vi } from "vitest";
import { declineIfGiven } from "../src/mcp-client-manager/auth-provider-recovery.js";
import { ElicitationManager } from "../src/mcp-client-manager/elicitation.js";
import { mcpSessionHash } from "../src/mcp-client-manager/mcp-call-target.js";
import {
  OpenToolRequests,
  ToolCallLedger,
  ToolCallMeter,
  toolCallSpanFields,
  type ToolCallSummary,
} from "../src/mcp-client-manager/tool-call-summary.js";

afterEach(() => {
  vi.useRealTimers();
});

/** A tool whose `_mcpCallFacts` returns `summary` for every call id. */
function toolWith(summary: ToolCallSummary | undefined) {
  return { _mcpCallFacts: () => ({ summary }) };
}

describe("ToolCallMeter", () => {
  it("counts overlapping waits once", () => {
    const meter = new ToolCallMeter();
    meter.addWait(100, 300);
    meter.addWait(200, 400);
    meter.addWait(250, 260);
    meter.addWait(1_000, 1_050);
    expect(meter.summary()).toEqual({ requestCount: 0, userWaitMs: 350 });
  });

  it("has no wait until one is charged", () => {
    const meter = new ToolCallMeter();
    meter.countRequest();
    expect(meter.summary()).toEqual({ requestCount: 1 });
  });

  it("ends an open wait at end(), then ignores further input", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const meter = new ToolCallMeter();
    meter.countRequest();
    const answer = meter.timeWait(() => new Promise<void>(() => {}));
    vi.setSystemTime(1_400);
    meter.end();
    meter.countRequest();
    meter.addWait(1_500, 2_000);
    vi.setSystemTime(3_000);
    expect(meter.summary()).toEqual({ requestCount: 1, userWaitMs: 400 });
    void answer;
  });

  it("ends a wait when its signal aborts, before the answer settles", async () => {
    vi.useFakeTimers({ now: 0 });
    const meter = new ToolCallMeter();
    const stop = new AbortController();
    let settle!: () => void;
    const answer = meter.timeWait(
      () => new Promise<void>((resolve) => (settle = resolve)),
      stop.signal
    );
    vi.setSystemTime(250);
    stop.abort();
    vi.setSystemTime(900);
    settle();
    await answer;
    expect(meter.summary().userWaitMs).toBe(250);
  });
});

describe("ToolCallMeter: token refreshes", () => {
  /** A refresh the test settles by hand, timed on a fresh meter. */
  function pendingRefresh(signal = new AbortController().signal) {
    const meter = new ToolCallMeter();
    let resolve!: (refreshed: boolean) => void;
    let reject!: (error: unknown) => void;
    const timed = meter.timeAuthRefresh(
      new Promise<boolean>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
      signal
    );
    return { meter, timed, resolve, reject };
  }

  /** The handler's own rejection of the error it was given: a decline. */
  function declined(given: Error) {
    return Promise.reject(given).catch(declineIfGiven(given));
  }

  it("times a refresh that produced a token and passes `true` through", async () => {
    vi.useFakeTimers({ now: 0 });
    const { meter, timed, resolve } = pendingRefresh();
    vi.setSystemTime(840);
    resolve(true);
    await expect(timed).resolves.toBe(true);
    expect(meter.summary()).toEqual({
      requestCount: 0,
      authRefresh: { count: 1, ms: 840 },
    });
  });

  it("records nothing when no refresh ran, and passes `false` through", async () => {
    const { meter, timed, resolve } = pendingRefresh();
    resolve(false);
    await expect(timed).resolves.toBe(false);
    expect(meter.summary()).toEqual({ requestCount: 0 });
  });

  it("marks a rejection `failed` and rethrows the same error", async () => {
    vi.useFakeTimers({ now: 0 });
    const { meter, timed, reject } = pendingRefresh();
    const error = new Error("no token");
    vi.setSystemTime(120);
    reject(error);
    await expect(timed).rejects.toBe(error);
    expect(meter.summary().authRefresh).toEqual({
      count: 1,
      ms: 120,
      failed: true,
    });
  });

  it("records nothing for a declined refresh, and rethrows it", async () => {
    const meter = new ToolCallMeter();
    const given = new Error("401");
    const timed = meter.timeAuthRefresh(
      declined(given),
      new AbortController().signal
    );
    await expect(timed).rejects.toBe(given);
    expect(meter.summary()).toEqual({ requestCount: 0 });
  });

  it("records a refresh the call stopped waiting on, without `failed`", async () => {
    vi.useFakeTimers({ now: 0 });
    const stop = new AbortController();
    const { meter, timed, reject } = pendingRefresh(stop.signal);
    vi.setSystemTime(300);
    stop.abort();
    reject(stop.signal.reason);
    await expect(timed).rejects.toBe(stop.signal.reason);
    expect(meter.summary().authRefresh).toEqual({ count: 1, ms: 300 });
  });

  it("closes a refresh still pending at end() with its time so far", async () => {
    vi.useFakeTimers({ now: 0 });
    const { meter, timed, reject } = pendingRefresh();
    vi.setSystemTime(250);
    meter.end();
    vi.setSystemTime(900);
    reject(new Error("late"));
    await timed.catch(() => undefined);
    expect(meter.summary().authRefresh).toEqual({ count: 1, ms: 250 });
  });

  it("records nothing for a refresh that starts after end()", async () => {
    const meter = new ToolCallMeter();
    meter.end();
    await meter.timeAuthRefresh(
      Promise.resolve(true),
      new AbortController().signal
    );
    expect(meter.summary()).toEqual({ requestCount: 0 });
  });

  it("sums refreshes one after another, and keeps `failed` once set", async () => {
    vi.useFakeTimers({ now: 0 });
    const meter = new ToolCallMeter();
    const signal = new AbortController().signal;
    const after = (ms: number, outcome: boolean | Error) => {
      let settle!: () => void;
      const timed = meter.timeAuthRefresh(
        new Promise<boolean>((resolve, reject) => {
          settle = () =>
            outcome instanceof Error ? reject(outcome) : resolve(outcome);
        }),
        signal
      );
      vi.setSystemTime(Date.now() + ms);
      settle();
      return timed;
    };
    await after(100, true);
    await after(50, new Error("no token")).catch(() => undefined);
    await after(200, true);
    await after(10, false);
    expect(meter.summary().authRefresh).toEqual({
      count: 3,
      ms: 350,
      failed: true,
    });
  });
});

describe("ToolCallMeter's task", () => {
  it("keeps the latest status until end(), then ignores more", () => {
    const meter = new ToolCallMeter();
    meter.recordTask("task-1", "working");
    meter.recordTask("task-1", "input_required");
    meter.end();
    meter.recordTask("task-1", "completed");
    expect(meter.summary()).toEqual({
      requestCount: 0,
      task: { id: "task-1", status: "input_required" },
    });
  });
});

describe("ToolCallLedger", () => {
  it("returns the same summary on a second read", () => {
    const ledger = new ToolCallLedger();
    const meter = new ToolCallMeter();
    ledger.begin("call-1", meter);
    meter.countRequest();
    meter.addWait(0, 40);
    meter.recordTask("task-9", "working");
    meter.end();
    const first = ledger.read("call-1");
    expect(first).toEqual({
      requestCount: 1,
      userWaitMs: 40,
      task: { id: "task-9", status: "working" },
    });
    expect(ledger.read("call-1")).toEqual(first);
  });

  it("reads the requests so far while the call runs", () => {
    const ledger = new ToolCallLedger();
    const meter = new ToolCallMeter();
    ledger.begin("call-1", meter);
    meter.countRequest();
    expect(ledger.read("call-1")).toEqual({ requestCount: 1 });
  });

  it("evicts the oldest settled entry past 500", () => {
    const ledger = new ToolCallLedger();
    for (let i = 0; i <= 500; i++) {
      const meter = new ToolCallMeter();
      ledger.begin(`call-${i}`, meter);
      meter.end();
    }
    expect(ledger.read("call-0")).toBeUndefined();
    expect(ledger.read("call-1")).toEqual({ requestCount: 0 });
    expect(ledger.read("call-500")).toEqual({ requestCount: 0 });
  });

  it("never evicts a call that is still running", () => {
    const ledger = new ToolCallLedger();
    const running = new ToolCallMeter();
    ledger.begin("call-0", running);
    for (let i = 1; i <= 500; i++) {
      const meter = new ToolCallMeter();
      ledger.begin(`call-${i}`, meter);
      meter.end();
    }
    running.countRequest();
    expect(ledger.read("call-0")).toEqual({ requestCount: 1 });
    expect(ledger.read("call-1")).toBeUndefined();
    expect(ledger.read("call-2")).toEqual({ requestCount: 0 });
  });

  it("starts a reused call id afresh", () => {
    const ledger = new ToolCallLedger();
    const first = new ToolCallMeter();
    ledger.begin("call-1", first);
    first.countRequest();
    first.recordTask("task-1");
    ledger.begin("call-1", new ToolCallMeter());
    expect(ledger.read("call-1")).toEqual({ requestCount: 0 });
  });
});

describe("OpenToolRequests: the 2025 rule", () => {
  const token = () => Symbol("question");

  it("charges the one request open on the question's server", () => {
    const open = new OpenToolRequests();
    const asker = new ToolCallMeter();
    const elsewhere = new ToolCallMeter();
    open.opened("a", asker);
    open.opened("b", elsewhere);
    const question = token();
    open.questionOpened("a", question, 100);
    open.questionClosed(question, 350);
    expect(asker.summary().userWaitMs).toBe(250);
    expect(elsewhere.summary().userWaitMs).toBeUndefined();
  });

  it("charges the request still open when the other ends during the question", () => {
    const open = new OpenToolRequests();
    const first = new ToolCallMeter();
    const second = new ToolCallMeter();
    const closeFirst = open.opened("a", first);
    open.opened("a", second);
    const question = token();
    open.questionOpened("a", question, 100);
    closeFirst();
    open.questionClosed(question, 300);
    expect(first.summary().userWaitMs).toBeUndefined();
    expect(second.summary().userWaitMs).toBe(200);
  });

  it("charges neither of two requests open throughout", () => {
    const open = new OpenToolRequests();
    const first = new ToolCallMeter();
    const second = new ToolCallMeter();
    open.opened("a", first);
    open.opened("a", second);
    const question = token();
    open.questionOpened("a", question, 100);
    open.questionClosed(question, 300);
    expect(first.summary().userWaitMs).toBeUndefined();
    expect(second.summary().userWaitMs).toBeUndefined();
  });

  it("charges the last candidate up to its end, then drops the question", () => {
    vi.useFakeTimers({ now: 400 });
    const open = new OpenToolRequests();
    const meter = new ToolCallMeter();
    const close = open.opened("a", meter);
    const question = token();
    open.questionOpened("a", question, 100);
    close();
    open.questionClosed(question, 900);
    expect(meter.summary().userWaitMs).toBe(300);
  });

  it("charges a call whose meter ends with the question open", () => {
    vi.useFakeTimers({ now: 250 });
    const open = new OpenToolRequests();
    const meter = new ToolCallMeter();
    open.opened("a", meter);
    open.questionOpened("a", token(), 100);
    meter.end();
    expect(meter.summary().userWaitMs).toBe(150);
  });

  it("never charges a request with no meter, and lets it make a question ambiguous", () => {
    const open = new OpenToolRequests();
    const metered = new ToolCallMeter();
    open.opened("a", metered);
    const closeToolsTab = open.opened("a");
    const question = token();
    open.questionOpened("a", question, 100);
    open.questionClosed(question, 300);
    expect(metered.summary().userWaitMs).toBeUndefined();

    const alone = token();
    closeToolsTab();
    open.questionOpened("a", alone, 400);
    open.questionClosed(alone, 500);
    expect(metered.summary().userWaitMs).toBe(100);
  });

  it("ignores a question with no request open and a late request of an ended call", () => {
    const open = new OpenToolRequests();
    const ended = new ToolCallMeter();
    ended.end();
    open.opened("a", ended);
    const question = token();
    open.questionOpened("a", question, 100);
    open.questionClosed(question, 300);
    expect(ended.summary()).toEqual({ requestCount: 0 });
  });

  it("charges a question the tracker purged once its handler reports the close", async () => {
    vi.useFakeTimers({ now: 1_000 });
    const elicitations = new ElicitationManager();
    const open = elicitations.observeWaits(new OpenToolRequests());
    const meter = new ToolCallMeter();
    open.opened("srv", meter);
    let answer!: () => void;
    const asked = elicitations.trackInput(
      "srv",
      () => new Promise<void>((resolve) => (answer = resolve))
    );
    vi.setSystemTime(1_300);
    elicitations.clearServer("srv");
    expect(elicitations.hasPendingForServer("srv")).toBe(false);
    answer();
    await asked;
    expect(meter.summary().userWaitMs).toBe(300);
  });
});

describe("toolCallSpanFields", () => {
  const startedAt = () => Date.now() - 1_000;

  it("maps a summary, hashing the task id", () => {
    const fields = toolCallSpanFields(
      toolWith({
        requestCount: 2,
        userWaitMs: 400,
        task: { id: "task-7", status: "input_required" },
      }),
      "call-1",
      startedAt()
    );
    expect(fields).toEqual({
      mcpRequestCount: 2,
      userWaitMs: 400,
      taskIdHash: mcpSessionHash("task-7"),
      taskStatus: "input_required",
    });
    expect(fields.taskIdHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(fields)).not.toContain("task-7");
  });

  it("drops MCPJam's unknown and any status outside the Tasks list", () => {
    for (const status of ["unknown", "Working", undefined]) {
      const fields = toolCallSpanFields(
        toolWith({
          requestCount: 1,
          task: { id: "t", ...(status ? { status } : {}) },
        }),
        "call-1",
        startedAt()
      );
      expect(fields).toEqual({
        mcpRequestCount: 1,
        taskIdHash: mcpSessionHash("t"),
      });
    }
  });

  it("keeps a count of 0 and writes no wait that was never charged", () => {
    expect(
      toolCallSpanFields(toolWith({ requestCount: 0 }), "call-1", startedAt())
    ).toEqual({ mcpRequestCount: 0 });
  });

  it("never reports a wait longer than the span so far", () => {
    vi.useFakeTimers({ now: 100_000 });
    const fields = toolCallSpanFields(
      toolWith({ requestCount: 1, userWaitMs: 60_000 }),
      "call-1",
      100_000 - 500
    );
    expect(fields.userWaitMs).toBe(500);
  });

  it("copies the refreshes the call waited on, and omits none", () => {
    const authRefresh = { count: 2, ms: 900, failed: true as const };
    const fields = toolCallSpanFields(
      toolWith({ requestCount: 3, authRefresh }),
      "call-1",
      startedAt()
    );
    expect(fields).toEqual({ mcpRequestCount: 3, authRefresh });
    expect(fields.authRefresh).not.toBe(authRefresh);
    expect(
      toolCallSpanFields(toolWith({ requestCount: 1 }), "call-1", startedAt())
    ).not.toHaveProperty("authRefresh");
  });

  it("is empty for an unmetered call, a non-MCP tool and a missing id", () => {
    expect(
      toolCallSpanFields(toolWith(undefined), "call-1", startedAt())
    ).toEqual({});
    expect(
      toolCallSpanFields({ execute: () => {} }, "call-1", startedAt())
    ).toEqual({});
    expect(toolCallSpanFields(undefined, "call-1", startedAt())).toEqual({});
    expect(
      toolCallSpanFields(toolWith({ requestCount: 1 }), undefined, startedAt())
    ).toEqual({});
  });
});
