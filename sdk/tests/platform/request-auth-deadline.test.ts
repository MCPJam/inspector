import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PlatformApiClient } from "../../src/platform/client.js";
import {
  exchangePlatformToken,
  getOAuthAccessToken,
  readStoredAuth,
  writeStoredAuth,
} from "../../src/platform-auth.js";

describe("a report request's deadline", () => {
  it("lets a shared refresh persist a rotated token after two callers time out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reports-auth-"));
    const file = join(dir, "auth.json");
    try {
      await writeStoredAuth(
        {
          version: 1,
          issuer: "https://issuer.example",
          clientId: "client",
          tokenEndpoint: "https://issuer.example/token",
          accessToken: "expired",
          refreshToken: "first",
          expiresAt: 0,
        },
        file
      );
      const exchange = Promise.withResolvers<Response>();
      const tokenFetch = vi.fn(() => exchange.promise);
      const platformFetch = vi.fn(() =>
        Promise.resolve(Response.json({ items: [] }))
      );
      const client = new PlatformApiClient({
        baseUrl: "https://platform.example/api/v1",
        timeoutMs: 25,
        getAuth: () =>
          getOAuthAccessToken({ authFilePath: file, fetchFn: tokenFetch }),
        fetch: platformFetch,
      });
      const read = () => client.listReports({ projectId: "project" });
      await Promise.all([
        expect(read()).rejects.toMatchObject({ code: "TIMEOUT" }),
        expect(read()).rejects.toMatchObject({ code: "TIMEOUT" }),
      ]);
      expect(tokenFetch).toHaveBeenCalledTimes(1);
      expect(platformFetch).not.toHaveBeenCalled();
      exchange.resolve(
        Response.json({
          access_token: "fresh",
          refresh_token: "second",
          expires_in: 3600,
        })
      );
      await expect(read()).resolves.toEqual({ items: [] });
      expect(readStoredAuth(file)?.refreshToken).toBe("second");
      expect(tokenFetch).toHaveBeenCalledTimes(1);
      expect(platformFetch).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("uses the remaining request budget after authentication and propagates caller cancellation", async () => {
    vi.useFakeTimers();
    try {
      const auth = new Promise<string>((resolve) =>
        setTimeout(() => resolve("fixture"), 70)
      );
      const platformFetch = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason),
              { once: true }
            )
          )
      );
      const client = new PlatformApiClient({
        baseUrl: "https://platform.example/api/v1",
        timeoutMs: 100,
        getAuth: () => auth,
        fetch: platformFetch,
      });
      const controller = new AbortController();
      const interrupted = expect(
        client.getMe({ signal: controller.signal })
      ).rejects.toThrow("stopped");
      const timedOut = expect(
        client.listReports({ projectId: "project" })
      ).rejects.toMatchObject({ code: "TIMEOUT" });
      controller.abort(new Error("stopped"));
      await interrupted;
      await vi.advanceTimersByTimeAsync(70);
      expect(platformFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30);
      await timedOut;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send a report write when serializing its body consumes the remaining budget", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const fetch = vi.fn(async () => Response.json({}));
      const client = new PlatformApiClient({
        baseUrl: "https://platform.example/api/v1",
        timeoutMs: 100,
        getAuth: () => {
          vi.setSystemTime(99);
          return "fixture";
        },
        fetch,
      });
      const inventory = {
        get features() {
          vi.setSystemTime(101);
          return [
            {
              name: "Notes",
              surface: "mcp" as const,
              sources: [{ url: "https://notes.example" }],
            },
          ];
        },
      };
      await expect(
        client.continueReport({
          projectId: "project",
          reportId: "report",
          step: "inventory_review",
          action: "approve",
          inventory,
        })
      ).rejects.toMatchObject({
        code: "TIMEOUT",
        status: 0,
        endpoint: "/projects/project/reports/report/continue",
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a token exchange whose provider stalls after headers", async () => {
    const controller = new AbortController();
    const fetch = async () => new Response(new ReadableStream({ start() {} }));
    const wait = expect(
      exchangePlatformToken(
        "https://issuer.example/token",
        {},
        fetch,
        "Could not sign in.",
        Date.now,
        controller.signal
      )
    ).rejects.toThrow("exchange deadline");
    await Promise.resolve();
    controller.abort(new Error("exchange deadline"));
    await wait;
  });
});
