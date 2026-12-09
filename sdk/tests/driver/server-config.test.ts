import { describe, expect, it } from "vitest";

import type { DriverContext } from "../../src/driver/context.js";
import { serverConfigFromWire } from "../../src/driver/handlers/server-config.js";
import { HandleTable } from "../../src/driver/handles.js";
import type {
  HttpServerConfig,
  MCPServerConfig,
} from "../../src/mcp-client-manager/types.js";

/** A context whose callbacks are local functions, keyed by callback id. */
function fakeContext(
  callbacks: Record<string, (...args: unknown[]) => unknown>
) {
  const calls: Array<[string, unknown[]]> = [];
  const unused = () => {
    throw new Error("These tests use no handles.");
  };
  const ctx: DriverContext = {
    handles: new HandleTable(),
    get: unused,
    withHandles: unused,
    callback:
      (ref) =>
      async (...args) => {
        calls.push([ref.$callback, args]);
        return callbacks[ref.$callback]?.(...args);
      },
  };
  return { ctx, calls };
}

function http(config: MCPServerConfig): HttpServerConfig {
  if (!("url" in config) || typeof config.url !== "string") {
    throw new Error("expected an HTTP config");
  }
  return config;
}

const methods = {
  tokens: { $callback: "tokens" },
  saveTokens: { $callback: "saveTokens" },
  clientInformation: { $callback: "clientInformation" },
  redirectToAuthorization: { $callback: "redirect" },
  saveCodeVerifier: { $callback: "saveCodeVerifier" },
  codeVerifier: { $callback: "codeVerifier" },
};

describe("serverConfigFromWire", () => {
  it("passes a stdio config through", () => {
    const { ctx } = fakeContext({});
    const config = { command: "node", args: ["server.js"] };
    expect(serverConfigFromWire(ctx, config)).toBe(config);
  });

  it("builds an OAuth provider from getters and client callbacks", async () => {
    const { ctx, calls } = fakeContext({
      tokens: () => ({ access_token: "a", token_type: "Bearer" }),
      clientInformation: () => null,
      codeVerifier: () => "v",
    });
    const config = http(
      serverConfigFromWire(ctx, {
        url: "https://mcp.example.com/mcp",
        authProvider: {
          redirectUrl: "http://localhost/callback",
          clientMetadata: { redirect_uris: ["http://localhost/callback"] },
          methods,
        },
      })
    );
    const provider = config.authProvider;
    if (!provider || !("tokens" in provider)) throw new Error("no provider");
    expect(provider.redirectUrl).toBe("http://localhost/callback");
    expect(provider.clientMetadata.redirect_uris).toEqual([
      "http://localhost/callback",
    ]);
    expect(await provider.tokens()).toEqual({
      access_token: "a",
      token_type: "Bearer",
    });
    // A client's None means "nothing stored".
    expect(await provider.clientInformation()).toBeUndefined();
    expect(await provider.codeVerifier()).toBe("v");
    await provider.redirectToAuthorization(new URL("https://auth.example/x"));
    expect(calls.at(-1)).toEqual(["redirect", ["https://auth.example/x"]]);
    expect("state" in provider).toBe(false);
  });

  it("rejects a callback answer of the wrong shape", async () => {
    const { ctx } = fakeContext({ tokens: () => ({ token: "a" }) });
    const config = http(
      serverConfigFromWire(ctx, {
        url: "https://mcp.example.com/mcp",
        authProvider: { clientMetadata: { redirect_uris: [] }, methods },
      })
    );
    const provider = config.authProvider;
    if (!provider || !("tokens" in provider)) throw new Error("no provider");
    await expect(provider.tokens()).rejects.toThrow(/access_token/);
  });

  it("sends onUnauthorized the error's name and message", async () => {
    const { ctx, calls } = fakeContext({
      refresh: () => ({ accessToken: "fresh" }),
    });
    const config = http(
      serverConfigFromWire(ctx, {
        url: "https://mcp.example.com/mcp",
        accessToken: "stale",
        onUnauthorized: { $callback: "refresh" },
      })
    );
    const result = await config.onUnauthorized?.({
      serverId: "s",
      error: new TypeError("401"),
    });
    expect(result).toEqual({ accessToken: "fresh" });
    expect(calls[0]).toEqual([
      "refresh",
      [{ serverId: "s", error: { name: "TypeError", message: "401" } }],
    ]);
  });
});
