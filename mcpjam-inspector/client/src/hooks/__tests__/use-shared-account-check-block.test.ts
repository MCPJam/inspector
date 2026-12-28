import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSharedAccountCheckBlock } from "../use-shared-account-check-block";

const state = vi.hoisted(() => ({
  hosted: false,
  loaded: true,
  error: "",
  servers: vi.fn(),
  accounts: vi.fn(),
}));
vi.mock("@/lib/config", () => ({
  get HOSTED_MODE() {
    return state.hosted;
  },
}));
vi.mock("@/hooks/useProjects", () => ({ useProjectServers: state.servers }));
vi.mock("@/hooks/use-hosted-oauth-connections", () => ({
  useHostedOAuthConnections: (
    _projectId: string,
    _serverId: string,
    enabled: boolean,
  ) => ({
    loaded: state.loaded,
    error: state.error,
    connections: enabled ? state.accounts() : [],
  }),
}));

const reason = () =>
  renderHook(() => useSharedAccountCheckBlock("p", "s")).result.current;

describe("useSharedAccountCheckBlock", () => {
  beforeEach(() => {
    state.hosted = false;
    state.loaded = true;
    state.error = "";
    state.servers.mockReturnValue({
      servers: [{ _id: "s", oauthSharingChangedAt: 1 }],
    });
    state.accounts.mockReset().mockReturnValue([]);
  });

  it.each([
    ["shared", true],
    ["project", true],
    ["personal", false],
    ["sharedByYou", false],
  ])("goes by the account in use (%s blocked: %s)", (access, blocked) => {
    state.accounts.mockReturnValue([
      { access: "shared", isDefault: false },
      { access, isDefault: true },
    ]);
    expect(Boolean(reason())).toBe(blocked);
  });

  it("blocks until server and account access are known", () => {
    state.servers.mockReturnValueOnce({ isLoading: true });
    expect(reason()).toMatch(/Checking/);
    state.loaded = false;
    expect(reason()).toMatch(/Checking/);
    state.error = "Unavailable";
    expect(reason()).toMatch(/Reload/);
  });

  it("never blocks the hosted app", () => {
    state.hosted = true;
    state.accounts.mockReturnValue([{ access: "shared", isDefault: true }]);
    expect(reason()).toBeUndefined();
  });

  it("loads no accounts for a server that was never shared", () => {
    state.servers.mockReturnValue({ servers: [{ _id: "s" }] });
    expect(reason()).toBeUndefined();
    expect(state.accounts).not.toHaveBeenCalled();
  });
});
