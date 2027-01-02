import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import {
  countToolDispatches,
  observeDesktopToolDispatches,
  type ToolDispatchOutcome,
} from "../desktop-tool-dispatch.js";

function unavailable(): never {
  throw new Error("private-observer-detail");
}

it("never lets a reporting failure replace a tool result or rejection", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const phase = draw.pick(["start", "settle", "healthy"] as const);
      const mode = draw.pick([
        "ok",
        "toolError",
        "timeout",
        "cancelled",
        "rejected",
        "accepted",
      ] as const);
      const rejected = ["timeout", "cancelled", "rejected"].includes(mode);
      const reply =
        mode === "accepted"
          ? { resultType: "task" }
          : { isError: mode === "toolError", content: [] };
      const error = Object.assign(new Error("private-server-detail"), {
        name: mode === "cancelled" ? "AbortError" : "Error",
        code: mode === "timeout" ? "REQUEST_TIMEOUT" : "other",
      });
      const execute = vi.fn(async () => {
        if (rejected) throw error;
        return reply;
      });
      const manager = { executeTool: execute };
      const settled: ToolDispatchOutcome[] = [];
      const stop = observeDesktopToolDispatches(() => {
        if (phase === "start") unavailable();
        return (outcome) => {
          settled.push(outcome);
          if (phase === "settle") unavailable();
        };
      });
      try {
        countToolDispatches(manager);
        const call = manager.executeTool();
        if (rejected) await expect(call).rejects.toBe(error);
        else await expect(call).resolves.toBe(reply);
        expect(execute).toHaveBeenCalledTimes(1);
        const expected =
          mode === "toolError" || mode === "rejected" ? "failed" : mode;
        const silent = phase === "start" || mode === "accepted";
        expect(settled).toEqual(silent ? [] : [expected]);
        draw.saw(rejected ? "rejected" : "resolved");
        draw.saw(silent ? "silent" : "settled");
      } finally {
        stop();
      }
    },
    { everyCase: true, maxCases: 18 },
  );
  expect(saw).toMatchObject({
    rejected: 9,
    resolved: 9,
    silent: 8,
    settled: 10,
  });
});

it("preserves an unreadable reply and leaves the outcome unknown", async () => {
  const reply = {
    get isError() {
      return unavailable();
    },
  };
  const manager = { executeTool: vi.fn(async () => reply) };
  const settle = vi.fn();
  const stop = observeDesktopToolDispatches(() => settle);
  try {
    countToolDispatches(manager);
    await expect(manager.executeTool()).resolves.toBe(reply);
    expect(settle).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("counts a missed report once and forgets it when the observer is replaced", async () => {
  const broken = {
    get code() {
      return unavailable();
    },
  };
  const manager = {
    executeTool: vi.fn(async () => {
      throw broken;
    }),
  };
  const missed: number[] = [];
  function observe() {
    return observeDesktopToolDispatches((n) => {
      missed.push(n);
      return vi.fn();
    });
  }
  const first = observe();
  countToolDispatches(manager);
  try {
    await expect(manager.executeTool()).rejects.toBe(broken);
    await expect(manager.executeTool()).rejects.toBe(broken);
  } finally {
    first();
  }
  const second = observe();
  try {
    await expect(manager.executeTool()).rejects.toBe(broken);
    expect(missed).toEqual([0, 1, 0]);
  } finally {
    second();
  }
});
