import { checkProperty, type Property } from "@mcpjam/testing/property";
import { renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { useApiContext } from "@/hooks/hosted/use-hosted-api-context";
import { delay } from "@/lib/delay";
import {
  clearGuestSession,
  forceRefreshGuestSessionOrThrow,
  getGuestBearerToken,
} from "@/lib/guest-session";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";
import { validateHostedServer } from "../servers-api";
import { getApiAuthorizationHeader, setApiContext } from "../context";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const target = { projectId: "project", serverId: "id", serverName: "demo" };
const check = (label: string) =>
  validateHostedServer("id", label, undefined, target).then(
    () => "ok",
    (error: unknown) =>
      error instanceof DOMException ? error.name : "unexpected",
  );

itWithClock(
  "a late poll cannot clear a newer poll or keep reading the new actor",
  async ({ advance }) => {
    const started = Date.now();
    const base = {
      projectId: "project",
      serverIdsByName: {},
      isAuthenticated: true,
      hasSession: true,
    };
    const guest = vi.fn(async () => null);
    const header = () => getApiAuthorizationHeader(guest);
    let oldReads = 0;
    const newPolls: number[] = [];
    setApiContext({
      ...base,
      taskOwnerId: "first",
      getAccessToken: async () => {
        if (++oldReads === 1) return null;
        await delay(200);
        throw new Error("old lookup rejected");
      },
    });
    try {
      const old = header();
      await advance(120);
      setApiContext({
        ...base,
        taskOwnerId: "next",
        getAccessToken: async () => {
          const elapsed = Date.now() - started;
          // Initial reads from the new caller, the old caller re-resolving,
          // and a sibling while the new poll is still in flight.
          if ([120, 300, 330].includes(elapsed)) return null;
          newPolls.push(elapsed);
          await delay(200);
          return "replacement";
        },
      });
      const next = header();
      await advance(210);
      const sibling = header();
      await advance(500);
      expect(newPolls).toEqual([220]);
      expect(oldReads).toBe(2);
      expect(await Promise.all([old, next, sibling])).toEqual(
        Array(3).fill("Bearer replacement"),
      );
      expect(guest).not.toHaveBeenCalled();
    } finally {
      setApiContext(null);
    }
  },
);

itWithClock(
  "keeps the shared token poll in the validation's own context",
  async ({ advance }) => {
    const property: Property = async (draw) => {
      const transition = draw.pick(["member", "guest", "unchanged"]);
      const result = draw.pick(["token", "missing", "failure"]);
      clearGuestSession();
      let firstReads = 0;
      let nextReads = 0;
      let guestReads = 0;
      const sent: string[] = [];
      const firstToken = async () => {
        const read = ++firstReads;
        if (read === 1 || read === 3) return null;
        if (read === 2) {
          await delay(200);
          if (result === "failure") throw new Error("fixture pending");
          if (result === "missing") return null;
        }
        return "original";
      };
      const nextToken = async () => (++nextReads === 1 ? null : "replacement");
      const { rerender, unmount } = renderHook(
        ({ user }) =>
          useApiContext({
            projectId: target.projectId,
            serverIdsByName: { demo: target.serverId },
            sessionUserId: user === "guest" ? undefined : user,
            taskOwnerId: user,
            isAuthenticated: user !== "guest",
            hasSession: user !== "guest",
            getAccessToken: user === "first" ? firstToken : nextToken,
          }),
        { initialProps: { user: "first" } },
      );
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/web/guest-session") {
          guestReads++;
          return Response.json({
            guestId: "visitor",
            token: "guest",
            expiresAt: Date.now() + 600000,
          });
        }
        const label =
          JSON.parse(String(init.body)).oauthAccessToken === "first"
            ? "first"
            : "next";
        const expected =
          transition === "unchanged"
            ? "original"
            : transition === "guest"
              ? "guest"
              : "replacement";
        const correct =
          new Headers(init.headers).get("authorization") ===
          "Bearer " + expected;
        sent.push(correct ? label : "wrong-owner");
        return Response.json({ success: true });
      });
      try {
        const first = check("first");
        await advance(120);
        expect(firstReads).toBe(2);
        expect(sent).toEqual([]);
        rerender({ user: transition === "unchanged" ? "first" : transition });
        const next = check("next");
        await advance(500);
        const verdicts = await Promise.all([first, next]);
        expect(sent.sort()).toEqual(
          transition === "unchanged" ? ["first", "next"] : ["next"],
        );
        expect(verdicts).toEqual([
          transition === "unchanged" ? "ok" : "AbortError",
          "ok",
        ]);
        expect(guestReads).toBe(transition === "guest" ? 1 : 0);
        expect(nextReads).toBe(transition === "member" ? 2 : 0);
        expect(firstReads).toBe(
          transition !== "unchanged" ? 2 : result === "token" ? 3 : 4,
        );
        draw.saw(transition);
        draw.saw(result);
      } finally {
        unmount();
        serverCheckQueue.cancelAll();
        clearGuestSession();
        vi.unstubAllGlobals();
      }
    };
    for (const replay of [
      [0, 0],
      [0, 1],
      [0, 2],
    ]) {
      expect((await checkProperty(property, { replay })).cases).toBe(1);
    }
    const { cases, saw } = await checkProperty(property, {
      everyCase: true,
      maxCases: 9,
      maxMs: 1500,
    });
    expect(cases).toBe(9);
    expect(saw).toEqual({
      member: 3,
      guest: 3,
      unchanged: 3,
      token: 3,
      missing: 3,
      failure: 3,
    });
  },
);

itWithClock(
  "retries a guest 401 only for a provably unchanged guest",
  async ({ advance }) => {
    const property: Property = async (draw) => {
      const from = draw.pick([undefined, "first"]);
      const to = draw.pick(["next", "first", undefined]);
      const warmed = draw.pick([false, true]);
      const same = !!from && from === to;
      clearGuestSession();
      let reads = 0;
      const sends: boolean[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/web/guest-session") {
          reads++;
          return Response.json({
            guestId: reads === 1 ? from : to,
            token: "guest-" + reads,
            expiresAt: Date.now() + 600000,
          });
        }
        sends.push(
          new Headers(init.headers).get("authorization") ===
            "Bearer guest-" + reads,
        );
        return sends.length === 1
          ? Response.json({ message: "expired" }, { status: 401 })
          : Response.json({ success: true });
      });
      if (warmed) await getGuestBearerToken();
      const { unmount } = renderHook(() =>
        useApiContext({
          projectId: target.projectId,
          serverIdsByName: { demo: "id" },
          getAccessToken: async () => null,
        }),
      );
      try {
        const pending = check("first");
        await advance(500);
        expect(await pending).toBe(same ? "ok" : "AbortError");
        expect(sends).toEqual(same ? [true, true] : [true]);
        expect(reads).toBe(2);
        draw.saw(warmed ? "cached" : "cold");
        draw.saw(same ? "renewed" : "blocked");
      } finally {
        unmount();
        serverCheckQueue.cancelAll();
        clearGuestSession();
        vi.unstubAllGlobals();
      }
    };
    expect((await checkProperty(property, { replay: [0, 0, 0] })).cases).toBe(
      1,
    );
    const { cases, saw } = await checkProperty(property, {
      everyCase: true,
      maxCases: 12,
      maxMs: 1500,
    });
    expect(cases).toBe(12);
    expect(saw).toEqual({ cached: 6, cold: 6, renewed: 2, blocked: 10 });
  },
);

itWithClock(
  "shares one initial guest lookup, even for a short-lived bearer",
  async ({ advance }) => {
    clearGuestSession();
    let reads = 0;
    let sent = 0;
    const { unmount } = renderHook(() =>
      useApiContext({
        projectId: target.projectId,
        serverIdsByName: { demo: "id" },
        getAccessToken: async () => null,
      }),
    );
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/web/guest-session") {
        reads++;
        await delay(100);
        return Response.json({
          guestId: "visitor",
          token: "fresh",
          expiresAt: Date.now() + 60_000,
        });
      }
      if (new Headers(init.headers).get("authorization") === "Bearer fresh")
        sent++;
      return Response.json({ success: true });
    });
    try {
      const jobs = Promise.all([check("first"), check("next")]);
      await advance(20);
      expect(reads).toBe(1);
      expect(sent).toBe(0);
      await advance(500);
      expect(await jobs).toEqual(["ok", "ok"]);
      expect(reads).toBe(1);
      expect(sent).toBe(2);
    } finally {
      unmount();
      serverCheckQueue.cancelAll();
      clearGuestSession();
      vi.unstubAllGlobals();
    }
  },
);

for (const cold of [false, true]) {
  itWithClock(
    "keeps a late guest lookup out of the replacement guest's authorization " +
      (cold ? "at startup" : "after expiry"),
    async ({ advance }) => {
      clearGuestSession();
      let reads = 0;
      const staleRead = cold ? 1 : 2;
      const sent: boolean[] = [];
      const { unmount } = renderHook(() =>
        useApiContext({
          projectId: target.projectId,
          serverIdsByName: { demo: "id" },
          getAccessToken: async () => null,
        }),
      );
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/web/guest-session") {
          const call = ++reads;
          if (call === staleRead) await delay(200);
          const guestId = call <= staleRead ? "first" : "next";
          return Response.json({
            guestId,
            token: "guest-" + guestId,
            expiresAt: Date.now() + 600000,
          });
        }
        sent.push(
          JSON.parse(String(init.body)).oauthAccessToken === "next" &&
            new Headers(init.headers).get("authorization") ===
              "Bearer guest-next",
        );
        return Response.json({ success: true });
      });
      try {
        if (!cold) {
          expect(await getGuestBearerToken()).toBe("guest-first");
          await advance(310000);
        }
        const first = cold
          ? getApiAuthorizationHeader(getGuestBearerToken)
          : check("first");
        await advance(20);
        expect(reads).toBe(staleRead);
        expect(await forceRefreshGuestSessionOrThrow()).toBe("guest-next");
        await advance(240);
        expect(await first).toBe(cold ? "Bearer guest-next" : "AbortError");
        expect(await getGuestBearerToken()).toBe("guest-next");
        expect(await check("next")).toBe("ok");
        expect(sent).toEqual([true]);
        expect(reads).toBe(staleRead + 1);
      } finally {
        unmount();
        serverCheckQueue.cancelAll();
        clearGuestSession();
        vi.unstubAllGlobals();
      }
    },
  );
}
