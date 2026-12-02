import { afterEach, describe, expect, it, vi } from "vitest";
import {
  reportServerOAuthRequired,
  subscribeServerOAuthRequired,
} from "../server-oauth-required";

describe("server OAuth-required reporter", () => {
  const unsubscribes: Array<() => void> = [];
  afterEach(() => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  });

  function listen() {
    const listener = vi.fn();
    unsubscribes.push(subscribeServerOAuthRequired(listener));
    return listener;
  }

  it("passes on an error that names a server and asks for sign-in", () => {
    const listener = listen();

    reportServerOAuthRequired({
      details: {
        oauthRequired: true,
        serverId: "srv_1",
        oauthUnavailableReason: "refresh_token_unavailable",
      },
      message: "Your sign-in expired.",
      startedAt: 1000,
    });

    expect(listener).toHaveBeenCalledWith({
      serverId: "srv_1",
      message: "Your sign-in expired.",
      reason: "refresh_token_unavailable",
      startedAt: 1000,
    });
  });

  it.each([
    ["refreshTokenInvalid", { refreshTokenInvalid: true }, "refresh_token_invalid"],
    ["refreshTokenUnavailable", { refreshTokenUnavailable: true }, "refresh_token_unavailable"],
  ])(
    "reads the reason from %s when the backend sent no reason code",
    (_label, flags, reason) => {
      const listener = listen();

      reportServerOAuthRequired({
        details: { oauthRequired: true, serverId: "srv_1", ...flags },
        message: "The stored refresh token was rejected. Please reconnect.",
        startedAt: 1,
      });

      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ reason }));
    },
  );

  it.each([
    ["no details", undefined],
    ["no oauthRequired", { serverId: "srv_1" }],
    ["oauthRequired that is not true", { oauthRequired: "yes", serverId: "srv_1" }],
    ["no server id", { oauthRequired: true }],
    ["an empty server id", { oauthRequired: true, serverId: "" }],
  ])("ignores an error with %s", (_label, details) => {
    const listener = listen();

    reportServerOAuthRequired({ details, message: "x", startedAt: 1 });

    expect(listener).not.toHaveBeenCalled();
  });

  it("stops calling a listener once it unsubscribes", () => {
    const listener = vi.fn();
    subscribeServerOAuthRequired(listener)();

    reportServerOAuthRequired({
      details: { oauthRequired: true, serverId: "srv_1" },
      message: "x",
      startedAt: 1,
    });

    expect(listener).not.toHaveBeenCalled();
  });
});
