import { afterEach, describe, expect, it, vi } from "vitest";
import { PlatformApiClient } from "../client.js";

const suite = { projectId: "p", suiteId: "s" };
const launch = {
  projectId: "p",
  body: { suiteId: "s", serverIds: ["server"] },
};
const refused = (seconds = 1) =>
  new Response(null, {
    status: 429,
    headers: { "Retry-After": String(seconds) },
  });

describe("eval launch rate limits", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits out repeated refusals of each request without restarting the operation", async () => {
    vi.useFakeTimers({ now: 0 });
    const attempts: string[] = [];
    const client = new PlatformApiClient({
      getAuth: () => "test",
      fetch: async (_, init) => {
        attempts.push(`${init?.method} ${Date.now()}`);
        if (attempts.length === 4) return Response.json(suite);
        if (attempts.length === 8) return Response.json({ runId: "started" });
        return refused(init?.method === "GET" ? 1 : 2);
      },
    });

    const result = client
      .getEvalSuite(suite)
      .then(() => client.createEvalRun(launch));
    const check = expect(result).resolves.toMatchObject({ runId: "started" });
    await Promise.all([check, vi.advanceTimersByTimeAsync(9000)]);
    expect(attempts).toEqual([
      "GET 0",
      "GET 1000",
      "GET 2000",
      "GET 3000",
      "POST 3000",
      "POST 5000",
      "POST 7000",
      "POST 9000",
    ]);
  });

  it.each([
    [undefined, 4],
    [0, 1],
    [1, 2],
    [2, 3],
  ])(
    "respects the original deadline and retry setting %s",
    async (rateLimitRetries, calls) => {
      vi.useFakeTimers();
      const fetch = vi.fn(async () => refused());
      const client = new PlatformApiClient({
        getAuth: () => "test",
        fetch,
        rateLimitRetries,
        timeoutMs: 4000,
      });
      const check = expect(client.createEvalRun(launch)).rejects.toMatchObject({
        status: 429,
      });
      await Promise.all([check, vi.advanceTimersByTimeAsync(3000)]);
      expect(fetch).toHaveBeenCalledTimes(calls);
    }
  );

  it.each([0, 503])(
    "does not resend a launch after an ambiguous failure (%i)",
    async (status) => {
      const fetch = vi.fn(async () => {
        if (!status) throw new TypeError("connection lost");
        return new Response(null, { status, headers: { "Retry-After": "1" } });
      });
      const client = new PlatformApiClient({ getAuth: () => "test", fetch });
      await expect(client.createEvalRun(launch)).rejects.toMatchObject({
        status,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );
});
