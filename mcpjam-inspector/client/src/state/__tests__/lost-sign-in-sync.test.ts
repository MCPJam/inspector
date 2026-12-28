import { describe, expect, it, vi } from "vitest";
import { createConnectedServer, createServer } from "@/test/factories";
import type { ServerWithName } from "@/state/app-types";
import { reportServerOAuthRequired } from "@/lib/server-oauth-required";
import { lostSignInFailure, subscribeLostSignInSync } from "../lost-sign-in-sync";

const CONNECTED_AT = Date.parse("2026-11-30T12:00:00Z");
const remote = [{ _id: "srv_1", name: "linden-omega" }];

function servers(server: ServerWithName): Record<string, ServerWithName> {
  return { [server.name]: server };
}

function event(overrides: Partial<Parameters<typeof lostSignInFailure>[0]> = {}) {
  return {
    serverId: "srv_1",
    message: 'Your sign-in to "linden-omega" expired.',
    reason: "refresh_token_unavailable",
    startedAt: CONNECTED_AT + 60_000,
    ...overrides,
  };
}

const connected = createConnectedServer({
  name: "linden-omega",
  lastConnectionTime: new Date(CONNECTED_AT),
});

describe("lostSignInFailure", () => {
  it("marks a connected server failed with the reconnect-ready error block", () => {
    const action = lostSignInFailure(event(), servers(connected), remote);

    expect(action).toMatchObject({
      type: "CONNECT_FAILURE",
      name: "linden-omega",
      error: 'Your sign-in to "linden-omega" expired.',
      normalized: { slug: "auth/oauth_refresh_failed" },
    });
  });

  it("uses the same block for a rejected sign-in", () => {
    const action = lostSignInFailure(
      event({ reason: "refresh_token_invalid" }),
      servers(connected),
      remote,
    );

    expect(action?.normalized?.slug).toBe("auth/oauth_refresh_failed");
  });

  it("leaves other sign-in reasons to the reducer's own description", () => {
    const action = lostSignInFailure(
      event({ reason: "credential_origin_mismatch" }),
      servers(connected),
      remote,
    );

    expect(action).toMatchObject({ type: "CONNECT_FAILURE", name: "linden-omega" });
    expect(action).not.toHaveProperty("normalized");
  });

  it.each(["connecting", "oauth-flow", "failed", "disconnected"] as const)(
    "leaves a %s server alone",
    (connectionStatus) => {
      const server = createServer({
        name: "linden-omega",
        connectionStatus,
        lastConnectionTime: new Date(CONNECTED_AT),
      });

      expect(lostSignInFailure(event(), servers(server), remote)).toBeNull();
    },
  );

  it("ignores a request that started before the server's latest connect", () => {
    expect(
      lostSignInFailure(
        event({ startedAt: CONNECTED_AT - 1 }),
        servers(connected),
        remote,
      ),
    ).toBeNull();
  });

  it("reads a connect time restored from storage as a string", () => {
    const restored = {
      ...connected,
      lastConnectionTime: new Date(CONNECTED_AT).toISOString(),
    } as unknown as ServerWithName;

    expect(
      lostSignInFailure(event({ startedAt: CONNECTED_AT - 1 }), servers(restored), remote),
    ).toBeNull();
  });

  it("ignores a server id this project does not know", () => {
    expect(
      lostSignInFailure(event({ serverId: "srv_other" }), servers(connected), remote),
    ).toBeNull();
  });
});

describe("subscribeLostSignInSync", () => {
  it("dispatches when a request reports a lost sign-in, and stops after unsubscribing", () => {
    const dispatch = vi.fn();
    const unsubscribe = subscribeLostSignInSync({
      dispatch,
      serversRef: { current: servers(connected) },
      remoteServersRef: { current: remote },
    });
    const details = {
      oauthRequired: true,
      serverId: "srv_1",
      oauthUnavailableReason: "refresh_token_unavailable",
    };

    reportServerOAuthRequired({ details, message: "expired", startedAt: CONNECTED_AT + 1 });
    unsubscribe();
    reportServerOAuthRequired({ details, message: "expired", startedAt: CONNECTED_AT + 1 });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "CONNECT_FAILURE", name: "linden-omega" }),
    );
  });
});
