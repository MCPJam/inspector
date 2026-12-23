import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { useSignInSharing } from "../use-sign-in-sharing";

const state = vi.hoisted(() => ({
  role: vi.fn(),
  save: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/hooks/useProjects", () => ({
  useCanManageProjectClients: state.role,
  useProjectServers: () => ({
    servers: [
      { _id: "other", oauthSharingChangedAt: 20 },
      { _id: "server-1", oauthSharingChangedAt: 10 },
    ],
  }),
}));
vi.mock("convex/react", () => ({
  useMutation: (reference: never) => (args: unknown) =>
    state.save(getFunctionName(reference), args),
}));
vi.mock("@/lib/apis/web/oauth-connections", () => ({
  notifyOAuthConnectionsChanged: state.notify,
}));

function sharing() {
  return renderHook(() =>
    useSignInSharing({
      projectId: "project-1",
      serverId: "server-1",
      enabled: true,
    }),
  ).result.current;
}

describe("useSignInSharing", () => {
  beforeEach(() => {
    state.role.mockReturnValue({ canManage: true });
    state.save.mockReset().mockResolvedValue(null);
    state.notify.mockReset();
  });

  it("uses the project admin role", () => {
    expect(sharing()).toMatchObject({ isAdmin: true, changedAt: 10 });
    expect(state.role).toHaveBeenCalledWith({
      isAuthenticated: true,
      projectId: "project-1",
    });
  });

  it("doesn't send an admin request from a member", async () => {
    state.role.mockReturnValue({ canManage: false });
    const member = sharing();
    expect(member.isAdmin).toBe(false);
    await expect(member.setSharing("a", "share")).rejects.toThrow();
    expect(state.save).not.toHaveBeenCalled();
  });

  it.each(["share", "unshare", "allowLocal", "denyLocal"] as const)(
    "only applies %s to the selected account, then reloads the list",
    async (operation) => {
      await sharing().setSharing("account-b", operation);
      expect(state.save).toHaveBeenCalledOnce();
      expect(state.save).toHaveBeenCalledWith("servers:setAccountSharing", {
        serverId: "server-1",
        connectionId: "account-b",
        operation,
      });
      expect(state.notify).toHaveBeenCalledOnce();
    },
  );

  it("leaves the list alone when the write is refused", async () => {
    state.save.mockRejectedValue(new Error("refused"));
    await expect(sharing().setSharing("b", "share")).rejects.toThrow("refused");
    expect(state.notify).not.toHaveBeenCalled();
  });
});
