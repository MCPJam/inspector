import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computerUnavailableError,
  provisionJourneySandbox,
} from "../control-plane-client.js";

describe("computerUnavailableError — remote 503s", () => {
  const realFetch = global.fetch;
  let previousConvexHttpUrl: string | undefined;
  let responseBody: Record<string, unknown>;

  beforeEach(() => {
    previousConvexHttpUrl = process.env.CONVEX_HTTP_URL;
    process.env.CONVEX_HTTP_URL = "https://convex.example";
    responseBody = {};
    global.fetch = vi.fn(async () =>
      new Response(JSON.stringify(responseBody), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    if (previousConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = previousConvexHttpUrl;
    }
    global.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it("uses capacity wording only for a typed capacity refusal", async () => {
    responseBody = { error: "The sandbox pool is full.", code: "at_capacity" };
    const result = await provisionJourneySandbox({
      bearer: "token",
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
    });

    if (result.ok) throw new Error("expected a capacity refusal");
    expect(computerUnavailableError(result, "journey")).toBe(
      "Computer unavailable: computers are at capacity right now. Try again in a moment.",
    );
  });

  it("describes an untyped 503 as a service outage, not capacity", async () => {
    responseBody = { error: "The gateway is temporarily unavailable." };
    const result = await provisionJourneySandbox({
      bearer: "token",
      runId: "run-1",
      targetId: "environment:env-1",
      sessionIdx: 0,
    });

    if (result.ok) throw new Error("expected an infrastructure refusal");
    expect(result).not.toHaveProperty("code");
    expect(computerUnavailableError(result, "journey")).toBe(
      "Computer unavailable: the computers service is temporarily unavailable. Try again in a moment.",
    );
  });
});
