import { checkProperty, type Property } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { act, renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { setApiContext } from "@/lib/apis/web/context";
import { clearHostedOAuthPendingState } from "@/lib/hosted-oauth-callback";
import { itWithClock } from "@/test/clock";
import { useHostedOAuthGate } from "../use-hosted-oauth-gate";

const validate = vi.hoisted(() => vi.fn());
const getStoredTokens = vi.hoisted(() =>
  vi.fn(() => ({ access_token: "synthetic" })),
);
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/apis/web/servers-api", () => ({
  validateHostedServer: validate,
}));
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  getStoredTokens,
  initiateOAuth: async () => ({ success: true }),
  OAUTH_PENDING_STORAGE_KEY: "test-pending",
}));

const servers = [
  {
    serverName: "demo",
    serverId: "s",
    useOAuth: true,
    serverUrl: null,
    clientId: null,
    oauthScopes: null,
  },
];

for (const change of ["switch", "refresh", "switch-with-late-success"]) {
  itWithClock(
    "protects the OAuth gate retry after an actor " + change,
    async ({ advance }) => {
      const context = {
        projectId: "p",
        serverIdsByName: { demo: "s" },
        taskOwnerId: "first",
      };
      setApiContext(context);
      validate.mockReset().mockResolvedValue({ success: true });
      const late = deferred<{ success: true }>();
      if (change === "switch-with-late-success") {
        validate.mockReturnValueOnce(late.promise);
      } else {
        validate.mockRejectedValueOnce(new Error("retry"));
      }
      const { result, unmount } = renderHook(() =>
        useHostedOAuthGate({
          surface: "project",
          pendingKey: "pending",
          servers,
        }),
      );
      try {
        await act(() => advance(25));
        expect(validate).toHaveBeenCalledTimes(1);
        expect(validate.mock.calls[0]?.[1]).toBe("synthetic");
        setApiContext({
          ...context,
          taskOwnerId: change === "refresh" ? "first" : "second",
        });
        late.resolve({ success: true });
        await act(() => advance(1000));
        expect(validate).toHaveBeenCalledTimes(change === "refresh" ? 2 : 1);
        expect(result.current.hasBusyOAuth).toBe(false);
        expect(result.current.oauthStateByServerId.s?.status).toBe(
          change === "refresh" ? "ready" : "needs_auth",
        );
      } finally {
        unmount();
        setApiContext(null);
      }
    },
  );
}

itWithClock(
  "keeps a newer authorization when an aborted verification settles",
  async ({ advance }) => {
    const check: Property = async (draw) => {
      const order = draw.pick(["old-first", "new-first"]);
      const stale = draw.pick(["success", "failure"]);
      const storage = draw.pick(["vault", "browser"]);
      const old = deferred<{ success: true }>();
      const fresh = deferred<{ success: true }>();
      validate
        .mockReset()
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(fresh.promise);
      const context = {
        projectId: "p",
        serverIdsByName: { demo: "s" },
        isAuthenticated: storage === "vault",
      };
      setApiContext({ ...context, taskOwnerId: "first" });
      const targets = [
        { ...servers[0], serverUrl: "https://example.invalid/mcp" },
      ];
      const { result, unmount } = renderHook(() =>
        useHostedOAuthGate({
          surface: "project",
          pendingKey: "pending",
          servers: targets,
          isAuthenticated: storage === "vault",
        }),
      );
      try {
        await act(() => advance(0));
        expect(validate).toHaveBeenCalledOnce();
        expect(validate.mock.calls[0]?.[1]).toBe(
          storage === "vault" ? undefined : "synthetic",
        );
        setApiContext({ ...context, taskOwnerId: "second" });
        act(() => result.current.markOAuthRequired({ serverId: "s" }));
        expect(result.current.oauthStateByServerId.s.status).toBe("needs_auth");
        getStoredTokens.mockReturnValue({ access_token: "replacement" });
        await act(() => result.current.authorizeServer(targets[0]));
        expect(result.current.oauthStateByServerId.s.status).toBe("verifying");
        const finishOld = () =>
          act(async () => {
            if (stale === "success") old.resolve({ success: true });
            else old.reject(new Error("stale"));
            await advance(500);
          });
        if (order === "old-first") {
          await finishOld();
          expect(result.current.oauthStateByServerId.s.status).toBe(
            "verifying",
          );
        }
        expect(validate).toHaveBeenCalledTimes(2);
        expect(validate.mock.calls[1]?.[1]).toBe(
          storage === "vault" ? undefined : "replacement",
        );
        await act(async () => {
          fresh.resolve({ success: true });
        });
        expect(result.current.oauthStateByServerId.s.status).toBe("ready");
        if (order === "new-first") await finishOld();
        expect(result.current.oauthStateByServerId.s.status).toBe("ready");
        expect(result.current.hasBusyOAuth).toBe(false);
        expect(validate).toHaveBeenCalledTimes(2);
        draw.saw(order);
        draw.saw(stale);
        draw.saw(storage);
      } finally {
        unmount();
        setApiContext(null);
        getStoredTokens.mockReset();
        clearHostedOAuthPendingState("demo");
        localStorage.removeItem("pending");
      }
    };
    await checkProperty(check, { replay: [1, 0, 0] });
    await checkProperty(check, { replay: [0, 0, 0] });
    const { cases, saw } = await checkProperty(check, {
      everyCase: true,
      maxCases: 8,
      maxMs: 2000,
    });
    expect(cases).toBe(8);
    expect(saw).toEqual({
      "old-first": 4,
      "new-first": 4,
      success: 4,
      failure: 4,
      vault: 4,
      browser: 4,
    });
  },
);
