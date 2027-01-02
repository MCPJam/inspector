import { beforeEach, describe, expect, it } from "vitest";
import {
  HOSTED_OAUTH_PENDING_STORAGE_KEY,
  attachHostedOAuthSession,
  clearHostedOAuthPendingState,
  getHostedOAuthCallbackContext,
  onlyStoresCredential,
  readHostedOAuthPendingMarker,
  resolveHostedOAuthReturnPath,
  writeHostedOAuthPendingMarker,
} from "../hosted-oauth-callback";

describe("hosted OAuth return paths", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("preserves scenario slug return paths", () => {
    writeHostedOAuthPendingMarker({
      surface: "scenario",
      serverName: "Asana",
      serverUrl: "https://example.com/mcp",
      returnPath: "/asana",
    });

    expect(readHostedOAuthPendingMarker()?.returnPath).toBe("/asana");
    expect(
      resolveHostedOAuthReturnPath({
        surface: "scenario",
        returnPath: "/asana",
      }),
    ).toBe("/asana");
  });

  it("preserves inline-surface toast suppression across a redirect", () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      serverName: "Asana",
      serverUrl: "https://example.com/mcp",
      returnPath: "/home",
      suppressErrorToast: true,
      suppressSuccessToast: true,
    });

    expect(readHostedOAuthPendingMarker()).toEqual(
      expect.objectContaining({
        suppressErrorToast: true,
        suppressSuccessToast: true,
      }),
    );
  });

  it("accepts legacy scenario hash return targets", () => {
    expect(
      resolveHostedOAuthReturnPath({
        surface: "scenario",
        returnPath: "#asana",
      }),
    ).toBe("/asana");
  });

  it("keeps project return targets on known app routes", () => {
    expect(
      resolveHostedOAuthReturnPath({
        surface: "project",
        returnPath: "#/evals",
      }),
    ).toBe("/evals");
    expect(
      resolveHostedOAuthReturnPath({
        surface: "project",
        returnPath: "/not-an-app-route",
      }),
    ).toBe("/servers");
  });

  it("reads in-flight pending markers that still use the old returnHash field", () => {
    localStorage.setItem(
      "mcp-hosted-oauth-pending",
      JSON.stringify({
        surface: "project",
        serverName: "Asana",
        serverUrl: "https://example.com/mcp",
        returnHash: "#/evals",
        startedAt: Date.now(),
      }),
    );

    expect(readHostedOAuthPendingMarker()?.returnPath).toBe("/evals");
  });
});

describe("a plugin server's sign-in marker", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const marker = {
    surface: "project" as const,
    projectId: "ws_1",
    serverId: "srv_mail",
    serverName: "mail (plugin)",
    serverUrl: "https://mail.example.com/mcp",
    returnPath: "/servers",
  };

  it("survives the redirect and makes the callback store a credential only", () => {
    writeHostedOAuthPendingMarker({
      ...marker,
      pluginSignIn: { pluginVersionId: "ver_mail", componentKey: "inbox" },
    });
    const read = readHostedOAuthPendingMarker();
    expect(read?.pluginSignIn).toEqual({
      pluginVersionId: "ver_mail",
      componentKey: "inbox",
    });
    expect(onlyStoresCredential(read)).toBe(true);
  });

  it("stores only callback metadata in both pending markers", () => {
    const input = {
      ...marker,
      sessionId: "session-1",
      clientSecret: "unexpected-secret",
      connectionIntent: {
        kind: "replace" as const,
        credentialId: "row-1",
        accessToken: "unexpected-token",
      },
    };
    writeHostedOAuthPendingMarker(input);
    for (const key of [
      HOSTED_OAUTH_PENDING_STORAGE_KEY,
      `${HOSTED_OAUTH_PENDING_STORAGE_KEY}:${marker.serverName}`,
    ]) {
      const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
      expect(stored).not.toHaveProperty("clientSecret");
      expect(stored.sessionId).toBe("session-1");
      expect(stored.connectionIntent).toEqual({
        kind: "replace",
        credentialId: "row-1",
      });
    }
  });

  it("does not restore a canceled attempt when its session arrives late", () => {
    writeHostedOAuthPendingMarker(marker);
    const attempt = readHostedOAuthPendingMarker()!;
    clearHostedOAuthPendingState(marker.serverName);
    expect(attachHostedOAuthSession(attempt, "late")).toBe(false);
    expect(readHostedOAuthPendingMarker()).toBeNull();
  });

  it("attaches a session only to the server that requested it", () => {
    writeHostedOAuthPendingMarker(marker);
    const attempt = readHostedOAuthPendingMarker()!;
    localStorage.setItem(`mcp-oauth-issued-state-${marker.serverName}`, "state-a");
    writeHostedOAuthPendingMarker({
      ...marker,
      serverId: "other",
      serverName: "calendar",
    });
    expect(attachHostedOAuthSession(attempt, "session-a")).toBe(true);
    expect(readHostedOAuthPendingMarker()).toMatchObject({
      serverName: "calendar",
      sessionId: null,
    });
    history.replaceState(null, "", "/oauth/callback?code=code-a&state=state-a");
    try {
      expect(getHostedOAuthCallbackContext()).toMatchObject({
        serverName: marker.serverName,
        sessionId: "session-a",
        startedAt: attempt.startedAt,
      });
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("drops a malformed binding, leaving an ordinary project callback", () => {
    localStorage.setItem(
      HOSTED_OAUTH_PENDING_STORAGE_KEY,
      JSON.stringify({
        ...marker,
        pluginSignIn: { pluginVersionId: "ver_mail" },
        startedAt: Date.now(),
      }),
    );
    const read = readHostedOAuthPendingMarker();
    expect(read?.serverId).toBe("srv_mail");
    expect(read?.pluginSignIn).toBeUndefined();
    expect(onlyStoresCredential(read)).toBe(false);
  });

  it("treats a connection change as credential-only too, and nothing else", () => {
    expect(onlyStoresCredential({ ...marker, startedAt: 1 })).toBe(false);
    expect(
      onlyStoresCredential({
        ...marker,
        startedAt: 1,
        connectionIntent: { kind: "add" },
      }),
    ).toBe(true);
    expect(onlyStoresCredential(null)).toBe(false);
  });

  it("keeps another server's pending marker intact when a concurrent server finishes first", () => {
    writeHostedOAuthPendingMarker({
      surface: "project",
      organizationId: "org_1",
      projectId: "proj_1",
      serverId: "srv_a",
      serverName: "Server A",
      serverUrl: "https://a.example.com/mcp",
      returnPath: "/playground",
    });
    localStorage.setItem("mcp-oauth-issued-state-Server A", "state-a");

    writeHostedOAuthPendingMarker({
      surface: "project",
      organizationId: "org_1",
      projectId: "proj_1",
      serverId: "srv_b",
      serverName: "Server B",
      serverUrl: "https://b.example.com/mcp",
      returnPath: "/playground",
    });
    localStorage.setItem("mcp-oauth-issued-state-Server B", "state-b");

    clearHostedOAuthPendingState("Server B");

    history.replaceState(null, "", "/oauth/callback?code=code-a&state=state-a");
    try {
      const ctx = getHostedOAuthCallbackContext();
      expect(ctx?.serverName).toBe("Server A");
      expect(ctx?.serverId).toBe("srv_a");
      expect(ctx?.returnPath).toBe("/playground");
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("does not clear a newer pending marker when startedAt does not match", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-04-12T00:00:00.000Z"));
      writeHostedOAuthPendingMarker({
        surface: "project",
        projectId: "proj_1",
        serverId: "srv_a",
        serverName: "Server A",
        serverUrl: "https://a.example.com/mcp",
        returnPath: "/playground",
      });
      const firstStartedAt = readHostedOAuthPendingMarker()!.startedAt;

      vi.setSystemTime(new Date("2026-04-12T00:00:05.000Z"));
      writeHostedOAuthPendingMarker({
        surface: "project",
        projectId: "proj_1",
        serverId: "srv_a",
        serverName: "Server A",
        serverUrl: "https://a.example.com/mcp",
        returnPath: "/playground",
      });
      const secondStartedAt = readHostedOAuthPendingMarker()!.startedAt;

      clearHostedOAuthPendingState("Server A", firstStartedAt);
      expect(readHostedOAuthPendingMarker()?.startedAt).toBe(secondStartedAt);

      clearHostedOAuthPendingState("Server A", secondStartedAt);
      expect(readHostedOAuthPendingMarker()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
