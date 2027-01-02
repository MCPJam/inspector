import { checkProperty } from "@mcpjam/testing/property";
import { expect, vi } from "vitest";
import { validateHostedServer } from "@/lib/apis/web/servers-api";
import { delay } from "@/lib/delay";
import { serverCheckQueue, ServerCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/session-token", () => ({ authFetch }));

const context = { projectId: "project", serverName: "shared", serverId: "id" };

itWithClock(
  "shares hosted validation but cancels only the caller whose deadline expired",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const { cases, saw } = await checkProperty(
        async (draw) => {
          const phase = draw.pick([
            "initial",
            "backoff",
            "retry",
            "queued",
          ] as const);
          const cancel = draw.pick([
            "first",
            "second",
            "both",
            "neither",
            "preaborted",
            "first-only-signal",
            "second-only-signal",
          ]);
          const first = new AbortController();
          const second = new AbortController();
          const firstReason = new DOMException(
            "First deadline",
            "TimeoutError",
          );
          const secondReason = new DOMException(
            "Second cancelled",
            "AbortError",
          );
          const signals: AbortSignal[] = [];
          const cancellations = vi.fn();
          const stop = serverCheckQueue.onCancel(cancellations);
          const listeners = [first, second].map(({ signal }) => ({
            added: vi.spyOn(signal, "addEventListener"),
            removed: vi.spyOn(signal, "removeEventListener"),
          }));
          try {
            authFetch
              .mockReset()
              .mockImplementation(
                async (
                  _url: string,
                  request: { signal: AbortSignal; onDispatch?: () => void },
                ) => {
                  request.onDispatch?.();
                  signals.push(request.signal);
                  await delay(100, request.signal);
                  if (
                    signals.length === 1 &&
                    (phase === "backoff" || phase === "retry")
                  )
                    return Response.json(
                      {
                        code: "RATE_LIMITED",
                        details: { reason: "SERVER_CHECK_QUEUE_TIMEOUT" },
                      },
                      { status: 429, headers: { "Retry-After": "2", "x-mcpjam-error-origin": "mcpjam" } },
                    );
                  return Response.json({ success: true });
                },
              );
            const run = (signal?: AbortSignal) =>
              validateHostedServer(
                "id",
                undefined,
                undefined,
                context,
                signal,
              ).then(
                () => "success",
                (error: unknown) => error,
              );
            const firstResult = run(
              cancel === "second-only-signal" ? undefined : first.signal,
            );
            if (phase !== "queued")
              await advance(
                phase === "initial" ? 10 : phase === "backoff" ? 200 : 2110,
              );
            if (cancel === "preaborted") second.abort(secondReason);
            const secondResult = run(
              cancel === "first-only-signal" ? undefined : second.signal,
            );
            if (phase !== "queued") await advance(10);
            const abortFirst =
              cancel === "first" ||
              cancel === "both" ||
              cancel === "first-only-signal";
            const abortSecond =
              cancel === "second" ||
              cancel === "both" ||
              cancel === "second-only-signal" ||
              cancel === "preaborted";
            if (abortFirst) first.abort(firstReason);
            if (abortSecond) second.abort(secondReason);
            await advance(1);
            const pending = Symbol("pending");
            const firstNow = await Promise.race([firstResult, pending]);
            const secondNow = await Promise.race([secondResult, pending]);
            await advance(3000);
            expect(firstNow).toBe(abortFirst ? firstReason : pending);
            expect(secondNow).toBe(abortSecond ? secondReason : pending);
            expect(await firstResult).toBe(
              abortFirst ? firstReason : "success",
            );
            expect(await secondResult).toBe(
              abortSecond ? secondReason : "success",
            );
            const expectedRequests = {
              queued: cancel === "both" ? 0 : 1,
              initial: 1,
              backoff: cancel === "both" ? 1 : 2,
              retry: 2,
            };
            expect(signals).toHaveLength(expectedRequests[phase]);
            if (phase === "initial" || phase === "retry")
              expect(signals.at(-1)?.aborted).toBe(cancel === "both");
            // Exhausting the callers of an ordinary validation only stops
            // that request. It does not cancel the server's connection.
            expect(cancellations).not.toHaveBeenCalled();
            expect(serverCheckQueue.state("project", "shared")).toBeUndefined();
            for (const { added, removed } of listeners) {
              for (const [event, handler] of added.mock.calls)
                expect(removed).toHaveBeenCalledWith(event, handler);
            }
            draw.saw(phase);
            draw.saw(cancel);
          } finally {
            stop();
            serverCheckQueue.cancelAll();
            for (const { added, removed } of listeners) {
              added.mockRestore();
              removed.mockRestore();
            }
          }
        },
        { everyCase: true, maxCases: 28, maxMs: 1500 },
      );
      expect(cases).toBe(28);
      expect(saw).toEqual({
        queued: 7,
        initial: 7,
        backoff: 7,
        retry: 7,
        first: 4,
        second: 4,
        both: 4,
        neither: 4,
        preaborted: 4,
        "first-only-signal": 4,
        "second-only-signal": 4,
      });
    } finally {
      jitter.mockRestore();
    }
  },
);

itWithClock(
  "supersedes the entire reconnect when its owner aborts",
  async ({ advance }) => {
    const queue = new ServerCheckQueue();
    const controller = new AbortController();
    const options = { ...context, identity: "connection-operation" };
    const run = vi.fn((signal: AbortSignal) => delay(100, signal));
    const first = queue.run({ ...options, signal: controller.signal }, run);
    const second = queue.run(options, run);
    expect(second).toBe(first);
    await advance(10);
    const reason = new DOMException("Superseded", "AbortError");
    const failed = expect(second).rejects.toBe(reason);
    controller.abort(reason);
    await advance(100);
    await failed;
    expect(run).toHaveBeenCalledOnce();
    expect(queue.state("project", "shared")).toBeUndefined();
  },
);
