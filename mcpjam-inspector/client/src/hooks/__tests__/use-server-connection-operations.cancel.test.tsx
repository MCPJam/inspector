import { checkProperty } from "@mcpjam/testing/property";
import { renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { delay } from "@/lib/delay";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";
import { useServerConnectionOperations } from "../use-server-connection-operations";

vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => ({ projectId: "project", serverId: "id" }),
}));

itWithClock(
  "preserves the interactive connection token when unrelated validation callers give up",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const operation = draw.pick([false, true]);
        const source = draw.pick(["callers", "server", "project", "all"]);
        const dispatch = vi.fn();
        const view = renderHook(() =>
          useServerConnectionOperations(
            "project",
            undefined,
            null,
            { current: new Map() },
            dispatch,
            { current: {} },
          ),
        );
        try {
          const first = new AbortController();
          const second = new AbortController();
          const run = vi.fn((signal: AbortSignal) => delay(100, signal));
          const start = (signal: AbortSignal) =>
            serverCheckQueue.run(
              {
                projectId: "project",
                serverName: "shared",
                identity: operation
                  ? "connection-operation"
                  : "[null,null,null]",
                signal,
              },
              run,
            );
          const checks = Promise.allSettled([
            start(first.signal),
            start(second.signal),
          ]);
          await advance(1);
          const token = view.result.current.nextOpToken("shared");
          if (source === "callers") {
            second.abort();
            await advance(10);
            expect(view.result.current.isStaleOp("shared", token)).toBe(false);
            first.abort();
          } else if (source === "server") {
            serverCheckQueue.cancelServer("project", "shared");
          } else if (source === "project") {
            serverCheckQueue.keepProject("other");
          } else {
            serverCheckQueue.cancelAll();
          }
          await advance(110);
          expect(await checks).toMatchObject([
            { status: "rejected", reason: { name: "AbortError" } },
            { status: "rejected", reason: { name: "AbortError" } },
          ]);
          expect(run).toHaveBeenCalledOnce();
          expect(run.mock.calls[0][0].aborted).toBe(true);
          const cancelled = operation || source !== "callers";
          expect(view.result.current.isStaleOp("shared", token)).toBe(
            cancelled,
          );
          expect(dispatch).toHaveBeenCalledTimes(cancelled ? 1 : 0);
          if (cancelled)
            expect(dispatch).toHaveBeenCalledWith({
              type: "CONNECT_CANCELLED",
              name: "shared",
              wasConnected: false,
            });
          draw.saw(source);
          draw.saw(cancelled ? "cancelled" : "preserved");
        } finally {
          view.unmount();
          serverCheckQueue.cancelAll();
        }
      },
      { everyCase: true, maxCases: 8, maxMs: 1000 },
    );
    expect(cases).toBe(8);
    expect(saw).toEqual({
      callers: 2,
      server: 2,
      project: 2,
      all: 2,
      cancelled: 7,
      preserved: 1,
    });
  },
);
