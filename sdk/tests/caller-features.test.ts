import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearCallerFeaturesCache,
  resolveCallerFeatures,
} from "../src/internal/mcp-surface.js";

const BASE_URL = "https://app.example.test/api/v1";

function stubReport(
  respond: () => Response | Promise<Response>
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => respond());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearCallerFeaturesCache();
});

describe("resolveCallerFeatures", () => {
  it("turns on the reported features this SDK knows", async () => {
    stubReport(() =>
      Response.json({
        enabled: ["mock-servers", "a-newer-beta"],
        organizations: [],
      })
    );
    await expect(
      resolveCallerFeatures({ baseUrl: BASE_URL, token: "token-a" })
    ).resolves.toEqual({ "mock-servers": true });
  });

  it("reads a failed report as nothing on", async () => {
    stubReport(() => new Response("not found", { status: 404 }));
    await expect(
      resolveCallerFeatures({ baseUrl: BASE_URL, token: "token-a" })
    ).resolves.toEqual({});
  });

  it("asks once per token per minute", async () => {
    const fetchMock = stubReport(() =>
      Response.json({ enabled: ["skills"], organizations: [] })
    );
    let now = 1_000;
    const resolve = (token: string) =>
      resolveCallerFeatures({ baseUrl: BASE_URL, token, now: () => now });

    await resolve("token-a");
    await resolve("token-a");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await resolve("token-b");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    now += 60_001;
    await resolve("token-a");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
