import { act, renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import { setApiContext } from "@/lib/apis/web/context";
import { delay } from "@/lib/delay";
import { itWithClock } from "@/test/clock";
import { useHostedOAuthGate } from "../use-hosted-oauth-gate";

const validate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/apis/web/servers-api", () => ({
  validateHostedServer: validate,
}));
vi.mock("@/lib/oauth/mcp-oauth", () => ({
  getStoredTokens: () => ({ access_token: "synthetic" }),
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
      if (change === "switch-with-late-success") {
        validate.mockImplementationOnce(async () => {
          await delay(100);
          return { success: true };
        });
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
