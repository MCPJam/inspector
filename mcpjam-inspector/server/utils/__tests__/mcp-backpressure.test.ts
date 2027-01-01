import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRetryableTransientError } from "@mcpjam/sdk";
import {
  createMcpBackpressureFetch,
  swarmQueueBudgetMs,
  type McpAdmissionCoordinator,
} from "../mcp-backpressure.js";

const url = "https://fixture.example/mcp";
const post = { method: "POST", body: JSON.stringify({ method: "tools/call" }) };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-21T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

function coordinator(): McpAdmissionCoordinator {
  return {
    admit: vi.fn(async () => ({
      allowed: true,
      retryAfterMs: 0,
      reason: "ready",
    })),
    report: vi.fn(async () => undefined),
  };
}

describe("MCP request admission", () => {
  it("coordinates two independent fetch wrappers after a throttle without replaying the failed call", async () => {
    let blockedUntil = 0;
    const shared: McpAdmissionCoordinator = {
      admit: vi.fn(async () => ({
        allowed: Date.now() >= blockedUntil,
        retryAfterMs: Math.max(0, blockedUntil - Date.now()),
        reason: "cooldown",
      })),
      report: vi.fn(async ({ retryAfterMs }) => {
        blockedUntil = Date.now() + retryAfterMs!;
      }),
    };
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("busy", { status: 429, headers: { "Retry-After": "3" } }),
      )
      .mockResolvedValue(new Response("ok"));
    const a = createMcpBackpressureFetch({
      key: "shared",
      fetch: upstream,
      coordinator: shared,
      jitter: () => 0,
    });
    const b = createMcpBackpressureFetch({
      key: "shared",
      fetch: upstream,
      coordinator: shared,
      jitter: () => 0,
    });
    expect((await a(url, post)).status).toBe(429);
    const next = b(url, post);
    await vi.advanceTimersByTimeAsync(2999);
    expect(upstream).toHaveBeenCalledTimes(1);
    const unrelated = createMcpBackpressureFetch({
      key: "other",
      fetch: upstream,
      coordinator: coordinator(),
    });
    await unrelated(url, post);
    await vi.advanceTimersByTimeAsync(1);
    expect((await next).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(shared.report).toHaveBeenCalledTimes(1);
  });

  it("paces discovery and initialization but lets listen, teardown and cancellation through", async () => {
    const c = coordinator();
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "protocol",
      fetch: upstream,
      coordinator: c,
    });
    for (const method of [
      "initialize",
      "tools/list",
      "resources/list",
      "notifications/cancelled",
    ]) {
      await fetch(url, { method: "POST", body: JSON.stringify({ method }) });
    }
    await fetch(url, { method: "GET" });
    await fetch(url, { method: "DELETE" });
    expect(c.admit).toHaveBeenCalledTimes(3);
    expect(upstream).toHaveBeenCalledTimes(6);
  });

  it("bypasses a full queue for Request cancellation without consuming the body", async () => {
    const c = coordinator();
    const upstream = vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(await (input as Request).text()),
    );
    const wrapped = createMcpBackpressureFetch({
      key: "request-cancel",
      fetch: upstream,
      coordinator: c,
      maxPending: 0,
    });
    const request = new Request(url, {
      method: "POST",
      body: JSON.stringify({ method: "notifications/cancelled" }),
    });
    expect(await (await wrapped(request)).json()).toEqual({
      method: "notifications/cancelled",
    });
    expect(c.admit).not.toHaveBeenCalled();
  });

  it("retains admission if a Request body cannot be cloned", async () => {
    const c = coordinator();
    const upstream = vi.fn(async () => new Response("ok"));
    const wrapped = createMcpBackpressureFetch({
      key: "used-request",
      fetch: upstream,
      coordinator: c,
    });
    const request = new Request(url, post);
    await request.text();
    await wrapped(request);
    expect(c.admit).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(request, undefined);
  });

  it("uses an init body override instead of Request cancellation", async () => {
    const c = coordinator();
    const upstream = vi.fn(async () => new Response("ok"));
    const wrapped = createMcpBackpressureFetch({
      key: "request-override",
      fetch: upstream,
      coordinator: c,
    });
    const request = new Request(url, {
      method: "POST",
      body: JSON.stringify({ method: "notifications/cancelled" }),
    });
    await wrapped(request, post);
    expect(c.admit).toHaveBeenCalledTimes(1);
    expect(request.bodyUsed).toBe(false);
  });

  it("cancels while waiting and releases the local queue slot", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockResolvedValue({
      allowed: false,
      retryAfterMs: 1000,
      reason: "pacing",
    });
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "cancel",
      fetch: upstream,
      coordinator: c,
      maxPending: 1,
      jitter: () => 0,
    });
    const abort = new AbortController();
    const pending = fetch(url, { ...post, signal: abort.signal });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(fetch(url, post)).rejects.toMatchObject({
      code: "mcp_admission_queue_full",
    });
    abort.abort();
    await rejected;
    expect(upstream).not.toHaveBeenCalled();
    vi.mocked(c.admit).mockResolvedValue({
      allowed: true,
      retryAfterMs: 0,
      reason: "ready",
    });
    await fetch(url, post);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("consumes cancellation for a queued request and forwards cancellation after dispatch", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockResolvedValue({
      allowed: false,
      retryAfterMs: 25_000,
      reason: "cooldown",
    });
    const upstream = vi.fn(async () => new Response(null, { status: 202 }));
    const fetch = createMcpBackpressureFetch({
      key: "queued-legacy-cancel",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 60_000 },
      jitter: () => 0,
    });
    const request = {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 7 }),
    };
    const cancel = {
      method: "POST",
      body: JSON.stringify({
        method: "notifications/cancelled",
        params: { requestId: 7 },
      }),
    };
    const pending = expect(fetch(url, request)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await fetch(url, cancel)).status).toBe(202);
    await pending;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(upstream).not.toHaveBeenCalled();

    vi.mocked(c.admit).mockResolvedValue({
      allowed: true,
      retryAfterMs: 0,
      reason: "ready",
    });
    await fetch(url, request);
    vi.mocked(c.admit).mockResolvedValue({
      allowed: false,
      retryAfterMs: 25_000,
      reason: "cooldown",
    });
    const reply = {
      method: "POST",
      body: JSON.stringify({ id: 7, result: {} }),
    };
    // A reply to the server's own request skips admission and its cooldown.
    const admitCalls = vi.mocked(c.admit).mock.calls.length;
    expect((await fetch(url, reply)).status).toBe(202);
    await fetch(url, cancel);
    expect(upstream.mock.calls).toEqual([
      [url, request],
      [url, reply],
      [url, cancel],
    ]);
    expect(c.admit).toHaveBeenCalledTimes(admitCalls);
  });

  it("reports a throttled JSON-RPC reply without queueing or replaying it", async () => {
    const c = coordinator();
    const upstream = vi.fn(
      async () =>
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "7" },
        }),
    );
    const fetch = createMcpBackpressureFetch({
      key: "reply-feedback",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 60_000 },
    });
    const reply = { method: "POST", body: JSON.stringify({ id: 7, result: {} }) };
    expect((await fetch(url, reply)).status).toBe(429);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(url, reply);
    expect(c.admit).not.toHaveBeenCalled();
    expect(c.report).toHaveBeenCalledExactlyOnceWith({
      status: 429,
      retryAfterMs: 7000,
    });
  });

  it("scales the Swarm queue budget with the rate, within pilot and reservation bounds", () => {
    expect(swarmQueueBudgetMs()).toBe(60_000);
    expect(swarmQueueBudgetMs(600)).toBe(60_000);
    expect(swarmQueueBudgetMs(6)).toBe(160_000);
    expect(swarmQueueBudgetMs(1)).toBe(600_000);
  });

  it("refuses a wait beyond the queue budget without dispatching", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockResolvedValueOnce({
      allowed: false,
      retryAfterMs: 10_000,
      reason: "pacing",
    });
    const upstream = vi.fn(async () => new Response(null, { status: 200 }));
    const fetch = createMcpBackpressureFetch({
      key: "queue-budget",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 10_000 },
      jitter: () => 0,
    });
    await expect(
      fetch(url, {
        method: "POST",
        body: JSON.stringify({ method: "tools/call", id: 9 }),
      }),
    ).rejects.toMatchObject({ code: "mcp_admission_wait_exhausted" });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("fires a reserved slot on time and checks it without taking another", async () => {
    const c = coordinator();
    vi.mocked(c.admit)
      .mockResolvedValueOnce({
        allowed: false,
        retryAfterMs: 150_000,
        reason: "reserved",
        reserved: true,
      })
      .mockResolvedValueOnce({
        allowed: true,
        retryAfterMs: 0,
        reason: "ready",
        reserved: false,
      });
    const upstream = vi.fn(async () => new Response(null, { status: 200 }));
    const fetch = createMcpBackpressureFetch({
      key: "reserved-slot",
      fetch: upstream,
      coordinator: c,
      // Rate 6 per minute: a slot 150 seconds out is still in line.
      swarm: { queueBudgetMs: swarmQueueBudgetMs(6) },
      jitter: () => 50,
    });
    const request = {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 11 }),
    };
    const admitted = expect(fetch(url, request)).resolves.toMatchObject({
      status: 200,
    });
    await vi.advanceTimersByTimeAsync(149_999);
    expect(upstream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await admitted;
    expect(upstream).toHaveBeenCalledExactlyOnceWith(url, request);
    expect(vi.mocked(c.admit).mock.calls.map(([, request]) => request)).toEqual(
      [
        { reserved: false, maxWaitMs: 159_000 },
        { reserved: true, maxWaitMs: 9_000 },
      ],
    );
  });

  it("gives up a held slot after a cooldown and takes a new one", async () => {
    const c = coordinator();
    vi.mocked(c.admit)
      .mockResolvedValueOnce({
        allowed: false,
        retryAfterMs: 1_000,
        reason: "reserved",
        reserved: true,
      })
      .mockResolvedValueOnce({
        allowed: false,
        retryAfterMs: 2_000,
        reason: "cooldown",
        reserved: false,
      })
      .mockResolvedValueOnce({
        allowed: true,
        retryAfterMs: 0,
        reason: "ready",
      });
    const upstream = vi.fn(async () => new Response(null, { status: 200 }));
    const fetch = createMcpBackpressureFetch({
      key: "cooldown-voids-slot",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 60_000 },
      jitter: () => 0,
    });
    const admitted = fetch(url, {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 12 }),
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await admitted).status).toBe(200);
    expect(
      vi.mocked(c.admit).mock.calls.map(([, request]) => request?.reserved),
    ).toEqual([false, true, false]);
  });

  it("aborts a follow-up admission check at the queue cutoff", async () => {
    const c = coordinator();
    vi.mocked(c.admit)
      .mockResolvedValueOnce({
        allowed: false,
        retryAfterMs: 4_000,
        reason: "cooldown",
      })
      .mockImplementationOnce(
        (signal) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      );
    const upstream = vi.fn(async () => new Response(null, { status: 200 }));
    const fetch = createMcpBackpressureFetch({
      key: "queued-admission-deadline",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 5_000 },
      jitter: () => 0,
      maxPending: 1,
    });
    const request = {
      method: "POST",
      body: JSON.stringify({ method: "tools/call", id: 11 }),
    };
    const exhausted = expect(fetch(url, request)).rejects.toMatchObject({
      code: "mcp_admission_wait_exhausted",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(c.admit).toHaveBeenCalledTimes(2);
    expect(vi.mocked(c.admit).mock.calls[1][0]?.aborted).toBe(true);
    await exhausted;
    expect(upstream).not.toHaveBeenCalled();
    expect((await fetch(url, request)).status).toBe(200);
  });

  it("paces the handshake acknowledgement within the queue budget", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockResolvedValueOnce({
      allowed: false,
      retryAfterMs: 25_000,
      reason: "pacing",
    });
    const upstream = vi.fn(async () => new Response(null, { status: 202 }));
    const fetch = createMcpBackpressureFetch({
      key: "legacy-handshake",
      fetch: upstream,
      coordinator: c,
      swarm: { queueBudgetMs: 60_000 },
      jitter: () => 0,
    });
    const acknowledgement = {
      method: "POST",
      body: JSON.stringify({ method: "notifications/initialized" }),
    };
    const received = expect(fetch(url, acknowledgement)).resolves.toMatchObject({
      status: 202,
    });
    await vi.advanceTimersByTimeAsync(24_999);
    expect(upstream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await received;
    expect(upstream).toHaveBeenCalledExactlyOnceWith(url, acknowledgement);
  });

  it("never shortens a cooldown to fit the wait budget", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockResolvedValue({
      allowed: false,
      retryAfterMs: 120_000,
      reason: "cooldown",
    });
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "budget",
      fetch: upstream,
      coordinator: c,
    });
    const error = await fetch(url, post).catch((e) => e);
    expect(error.code).toBe("mcp_admission_wait_exhausted");
    expect(isRetryableTransientError(error)).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("fails closed on coordinator errors without inheriting a retryable network error", async () => {
    const c = coordinator();
    vi.mocked(c.admit).mockRejectedValue(new TypeError("fetch failed"));
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "outage",
      fetch: upstream,
      coordinator: c,
    });
    const error = await fetch(url, post).catch((e) => e);
    expect(error.code).toBe("mcp_admission_unavailable");
    expect(isRetryableTransientError(error)).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    [429, "30", 30_000, true],
    [429, "Mon, 21 Sep 2026 12:00:45 GMT", 45_000, true],
    [429, "nonsense", undefined, true],
    [429, "1e308", undefined, true],
    [503, "1e308", undefined, false],
    [429, "1e20", undefined, true],
    [503, "30", 30_000, true],
    [503, "nonsense", undefined, false],
  ])(
    "reports HTTP %s Retry-After %j without replay",
    async (status, header, wait, report) => {
      const c = coordinator();
      const response = new Response("busy", {
        status,
        headers: { "Retry-After": header },
      });
      const upstream = vi.fn(async () => response);
      const fetch = createMcpBackpressureFetch({
        key: `header-${status}-${header}`,
        fetch: upstream,
        coordinator: c,
      });
      expect(await fetch(url, post)).toBe(response);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(c.report).toHaveBeenCalledTimes(report ? 1 : 0);
      if (report)
        expect(c.report).toHaveBeenCalledWith({
          status,
          ...(wait !== undefined ? { retryAfterMs: wait } : {}),
        });
    },
  );

  it("stops this wrapper after feedback cannot be persisted", async () => {
    const c = coordinator();
    vi.mocked(c.report).mockRejectedValue(new Error("offline"));
    const upstream = vi.fn(async () => new Response("busy", { status: 429 }));
    const fetch = createMcpBackpressureFetch({
      key: "feedback",
      fetch: upstream,
      coordinator: c,
    });
    await expect(fetch(url, post)).rejects.toMatchObject({
      code: "mcp_admission_unavailable",
    });
    await expect(fetch(url, post)).rejects.toMatchObject({
      code: "mcp_admission_unavailable",
    });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("does not dispatch if cancellation arrives during the admission check", async () => {
    const abort = new AbortController();
    const c = coordinator();
    vi.mocked(c.admit).mockImplementation(async () => {
      abort.abort();
      return { allowed: true, retryAfterMs: 0, reason: "ready" };
    });
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "race",
      fetch: upstream,
      coordinator: c,
    });
    await expect(
      fetch(url, { ...post, signal: abort.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("leaves unenrolled traffic unchanged", async () => {
    const c = coordinator();
    const upstream = vi.fn(async () => new Response("ok"));
    const fetch = createMcpBackpressureFetch({
      key: "off",
      fetch: upstream,
      coordinator: c,
      enabled: () => false,
    });
    await fetch(url, post);
    expect(c.admit).not.toHaveBeenCalled();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("pauses a setup pausable deadline while waiting in the real backpressure queue, and aborts on Stop Run", async () => {
    vi.useFakeTimers();
    try {
      const { runWithQueueWaitObserver, withPausableDeadline } = await import(
        "../run-supervisor/pausable-deadline"
      );

      // 1. Wait 120s (> 90s active budget) in real createMcpBackpressureFetch, then succeed.
      let checks = 0;
      const c = coordinator();
      vi.mocked(c.admit).mockImplementation(async () => {
        checks++;
        if (checks <= 4) {
          return {
            allowed: false,
            retryAfterMs: 30_000,
            reason: "rate_limited",
          };
        }
        return { allowed: true, retryAfterMs: 0, reason: "ready" };
      });
      const upstream = vi.fn(async () => new Response("ok"));
      const bpFetch = createMcpBackpressureFetch({
        key: "pausable-real-queue",
        fetch: upstream,
        coordinator: c,
        swarm: { queueBudgetMs: 180_000 },
        jitter: () => 0,
      });

      const deadline = withPausableDeadline(undefined, {
        activeMs: 90_000,
        totalMs: 15 * 60_000,
        label: "setup",
      });
      try {
        const resPromise = runWithQueueWaitObserver(deadline, () =>
          bpFetch(url, post),
        );
        await vi.advanceTimersByTimeAsync(120_000 + 1_000);
        const res = await resPromise;
        expect(res.ok).toBe(true);
        expect(deadline.signal.aborted).toBe(false);
        expect(upstream).toHaveBeenCalledTimes(1);
      } finally {
        deadline.dispose();
      }

      // 2. Stop Run (parent abort) interrupts real createMcpBackpressureFetch immediately.
      const stopRun = new AbortController();
      const c2 = coordinator();
      vi.mocked(c2.admit).mockResolvedValue({
        allowed: false,
        retryAfterMs: 60_000,
        reason: "rate_limited",
      });
      const bpFetch2 = createMcpBackpressureFetch({
        key: "pausable-real-abort",
        fetch: vi.fn(async () => new Response("ok")),
        coordinator: c2,
        swarm: { queueBudgetMs: 180_000 },
        jitter: () => 0,
      });
      const stopDeadline = withPausableDeadline(stopRun.signal, {
        activeMs: 90_000,
        totalMs: 15 * 60_000,
        label: "setup",
      });
      try {
        const stoppedPromise = runWithQueueWaitObserver(stopDeadline, () =>
          bpFetch2(url, post),
        );
        await vi.advanceTimersByTimeAsync(100);
        stopRun.abort(new DOMException("Run stopped", "AbortError"));
        await expect(stoppedPromise).rejects.toMatchObject({
          name: "AbortError",
        });
      } finally {
        stopDeadline.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
