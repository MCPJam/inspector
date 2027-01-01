import { checkProperty, type Property } from "@mcpjam/testing/property";
import { renderHook } from "@testing-library/react";
import { useApiContext } from "@/hooks/hosted/use-hosted-api-context";
import {
  clearGuestSession,
  forceRefreshGuestSessionOrThrow,
} from "@/lib/guest-session";
import { expect, vi } from "vitest";
import { track } from "@/lib/analytics";
import {
  createConnectOutcomeTracker,
  type QueuedReconnectTiming,
} from "@/lib/connect-outcome-telemetry";
import { delay } from "@/lib/delay";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";
import {
  getApiContextRevision,
  resetTokenCache,
  setApiContext,
} from "../context";
import { validateHostedServer } from "../servers-api";

vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({
  getAnalyticsOrganizationGroup: () => null,
  track: vi.fn(),
}));

itWithClock(
  "never submits an earlier actor's validation under another bearer",
  async ({ advance }) => {
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const checkActor: Property = async (draw) => {
        const phase = draw.pick(["backoff", "authorization", "pre-slot"]);
        const update = draw.pick(["switch", "refresh", "configuration"]);
        const target = { projectId: "p", serverId: "s", serverName: "demo" };
        const sent: string[] = [];
        let member = "original";
        const context = {
          projectId: target.projectId,
          serverIdsByName: { demo: target.serverId },
          taskOwnerId: "first",
          isAuthenticated: true,
          hasSession: true,
          getAccessToken: async () => {
            if (phase === "authorization") await delay(80);
            return member;
          },
        };
        setApiContext(context);
        const revision = getApiContextRevision();
        vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
          const old =
            JSON.parse(String(init.body)).oauthAccessToken === "initial";
          const auth = new Headers(init.headers).get("authorization");
          const owner =
            auth === "Bearer original"
              ? "first"
              : auth === "Bearer changed"
                ? "second"
                : auth === "Bearer renewed"
                  ? "renewed"
                  : "missing";
          sent.push([old ? "initial" : "sibling", owner].join("/"));
          if (phase === "backoff" && sent.length === 1)
            return Response.json(
              {
                code: "RATE_LIMITED",
                details: { reason: "SERVER_CHECK_QUEUE_TIMEOUT" },
              },
              { status: 429, headers: { "Retry-After": "2", "x-mcpjam-error-origin": "mcpjam" } },
            );
          return Response.json({ success: true });
        });
        try {
          const holds = Array.from(
            { length: phase === "pre-slot" ? 10 : 0 },
            (_, i) =>
              serverCheckQueue.run(
                { projectId: "p", serverName: "hold" + i, identity: "hold" },
                async () => delay(80),
              ),
          );
          const check = (token: string) =>
            validateHostedServer("s", token, undefined, target).then(
              () => "ok",
              (error: unknown) =>
                error instanceof DOMException ? error.name : "error",
            );
          const initial = check("initial");
          await advance(10);
          const before = [...sent];
          if (update === "switch") {
            setApiContext({
              ...context,
              taskOwnerId: "second",
              getAccessToken: async () => "changed",
            });
          } else if (update === "refresh") {
            member = "renewed";
            resetTokenCache();
          } else {
            setApiContext({ ...context, clientCapabilities: { roots: {} } });
          }
          const sibling = check("sibling");
          await advance(2500);
          const results = await Promise.all([initial, sibling, ...holds]);
          expect(before).toEqual(phase === "backoff" ? ["initial/first"] : []);
          expect(getApiContextRevision() - revision).toBe(
            update === "refresh" ? 0 : 1,
          );
          expect(sent).not.toContain("initial/second");
          const owner =
            update === "switch"
              ? "second"
              : update === "refresh"
                ? "renewed"
                : "first";
          expect(sent.slice(before.length).sort()).toEqual(
            update === "switch"
              ? ["sibling/second"]
              : ["initial/" + owner, "sibling/" + owner],
          );
          expect(results.slice(0, 2)).toEqual([
            update === "switch" ? "AbortError" : "ok",
            "ok",
          ]);
          expect(serverCheckQueue.state("p", "demo")).toBeUndefined();
          draw.saw(phase);
          draw.saw(update);
        } finally {
          serverCheckQueue.cancelAll();
          setApiContext(null);
          vi.unstubAllGlobals();
        }
      };
      for (const phase of [0, 1, 2]) {
        const replay = await checkProperty(checkActor, { replay: [phase, 0] });
        expect(replay.saw.switch).toBe(1);
      }
      const { cases, saw } = await checkProperty(checkActor, {
        everyCase: true,
        maxCases: 9,
        maxMs: 1500,
      });
      expect(cases).toBe(9);
      expect(saw).toEqual({
        backoff: 3,
        authorization: 3,
        "pre-slot": 3,
        switch: 3,
        refresh: 3,
        configuration: 3,
      });
    } finally {
      jitter.mockRestore();
    }
  },
);

itWithClock(
  "keeps a new guest's validation off the previous guest's cached bearer",
  async ({ advance }) => {
    clearGuestSession();
    const { unmount } = renderHook(() =>
      useApiContext({
        projectId: "p",
        serverIdsByName: { demo: "s" },
        getAccessToken: async () => null,
      }),
    );
    let sessions = 0;
    const sent: boolean[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === "/api/web/guest-session") {
        sessions++;
        return Response.json({
          guestId: "guest-" + sessions,
          token: "token-" + sessions,
          expiresAt: Date.now() + 600000,
        });
      }
      sent.push(
        new Headers(init.headers).get("authorization") ===
          "Bearer token-" + sessions,
      );
      return Response.json({ success: true });
    });
    try {
      const validate = () =>
        validateHostedServer("s", undefined, undefined, {
          projectId: "p",
          serverId: "s",
          serverName: "demo",
        });
      await validate();
      await advance(10);
      await forceRefreshGuestSessionOrThrow();
      await validate();
      expect(sessions).toBe(2);
      expect(sent).toEqual([true, true]);
    } finally {
      unmount();
      clearGuestSession();
      serverCheckQueue.cancelAll();
      vi.unstubAllGlobals();
    }
  },
);

itWithClock(
  "settles only the old pending reconnect on a same-project account switch",
  async ({ advance }) => {
    const context = {
      projectId: "p",
      serverIdsByName: { demo: "s" },
      taskOwnerId: "first",
      isAuthenticated: true,
    };
    setApiContext(context);
    vi.mocked(track).mockClear();
    const { observe } = createConnectOutcomeTracker();
    const timing: QueuedReconnectTiming = {};
    const check = {
      projectId: "p",
      serverName: "demo",
      identity: "connection-operation",
    };
    const server = { name: "demo", config: { url: "https://example.invalid" } };
    try {
      const job = serverCheckQueue
        .run(
          { ...check, onAutomaticStop: () => timing.cancelAttempt?.() },
          async () => {
            observe({ type: "RECONNECT_REQUEST", ...server }, timing);
            throw {
              status: 429,
              details: { reason: "SERVER_CHECK_QUEUE_TIMEOUT" },
            };
          },
        )
        .catch((error: unknown) =>
          error instanceof DOMException ? error.name : "unexpected",
        );
      await advance(50);
      expect(serverCheckQueue.state("p", "demo")).toBe("queued");
      setApiContext({ ...context, taskOwnerId: "second" });
      const sibling = serverCheckQueue.run(check, async () => {
        observe({ type: "RECONNECT_REQUEST", ...server });
        observe({ type: "CONNECT_SUCCESS", ...server });
      });
      await advance(2500);
      expect(await job).toBe("AbortError");
      await sibling;
      observe({ type: "DISCONNECT", name: "demo" });
      expect(vi.mocked(track).mock.calls).toEqual(
        ["cancelled", "success"].map((outcome, i) => [
          "server_connect_outcome",
          {
            outcome,
            flow: "reconnect",
            hosted: true,
            transport: "http",
            duration_ms: i === 0 ? 50 : 0,
          },
          null,
        ]),
      );
    } finally {
      serverCheckQueue.cancelAll();
      setApiContext(null);
    }
  },
);

for (const change of ["switch", "refresh"]) {
  itWithClock(
    "protects the guest 401 retry during " + change,
    async ({ advance }) => {
      clearGuestSession();
      const { unmount } = renderHook(() =>
        useApiContext({
          projectId: "p",
          serverIdsByName: { demo: "s" },
          getAccessToken: async () => null,
        }),
      );
      let sessions = 0;
      const requests: boolean[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/web/guest-session") {
          sessions++;
          return Response.json({
            guestId: change === "switch" && sessions > 1 ? "second" : "first",
            token: "guest-" + sessions,
            expiresAt: Date.now() + 600000,
          });
        }
        requests.push(
          new Headers(init.headers).get("authorization") ===
            "Bearer guest-" + sessions,
        );
        if (requests.length === 1)
          return Response.json({ message: "renew" }, { status: 401 });
        return Response.json({ success: true });
      });
      try {
        const run = validateHostedServer("s", "synthetic", undefined, {
          projectId: "p",
          serverId: "s",
          serverName: "demo",
        }).then(
          () => "ok",
          (error: unknown) =>
            error instanceof DOMException ? error.name : "error",
        );
        await advance(500);
        expect(await run).toBe(change === "switch" ? "AbortError" : "ok");
        expect(sessions).toBe(2);
        expect(requests).toEqual(change === "switch" ? [true] : [true, true]);
      } finally {
        unmount();
        clearGuestSession();
        serverCheckQueue.cancelAll();
        vi.unstubAllGlobals();
      }
    },
  );

  itWithClock(
    "protects queued reconnect before Convex resolves on " + change,
    async ({ advance }) => {
      const getAccessToken = async () => "first";
      const { rerender, unmount } = renderHook(
        ({ user }) =>
          useApiContext({
            projectId: "p",
            serverIdsByName: { demo: "s" },
            isAuthenticated: true,
            hasSession: true,
            sessionUserId: user,
            getAccessToken,
          }),
        { initialProps: { user: "first" } },
      );
      const stopped = vi.fn();
      const run = vi.fn(async () => "ok");
      try {
        const check = serverCheckQueue
          .run(
            {
              projectId: "p",
              serverName: "demo",
              identity: "connection-operation",
              onAutomaticStop: stopped,
            },
            run,
          )
          .catch((error: unknown) =>
            error instanceof DOMException ? error.name : "error",
          );
        rerender({ user: change === "switch" ? "second" : "first" });
        await advance(50);
        expect(await check).toBe(change === "switch" ? "AbortError" : "ok");
        expect(stopped).toHaveBeenCalledTimes(change === "switch" ? 1 : 0);
        expect(run).toHaveBeenCalledTimes(change === "switch" ? 0 : 1);
        expect(serverCheckQueue.state("p", "demo")).toBeUndefined();
      } finally {
        unmount();
        serverCheckQueue.cancelAll();
      }
    },
  );
}
