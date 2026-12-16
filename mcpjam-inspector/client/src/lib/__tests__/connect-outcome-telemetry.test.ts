import { beforeEach, describe, expect, it, vi } from "vitest";

const { trackMock } = vi.hoisted(() => ({ trackMock: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: trackMock }));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));

import {
  createConnectOutcomeTracker,
  resolveConnectFailureNormalized,
} from "../connect-outcome-telemetry";
import { describeError } from "@mcpjam/sdk/browser";
import { OAUTH_AUTHORIZATION_CANCELLED_MESSAGE } from "../hosted-oauth-resume";

const config = { url: "https://secret.example.com/mcp" } as never;

function setup() {
  let clock = 1_000;
  const tracker = createConnectOutcomeTracker(() => clock);
  const dispatched: unknown[] = [];
  const dispatch = tracker.wrapDispatch((a) => dispatched.push(a));
  return {
    dispatch,
    dispatched,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const lastProps = () => trackMock.mock.calls.at(-1)?.[1];

beforeEach(() => trackMock.mockReset());

describe("connect outcome telemetry", () => {
  it("emits one event per attempt with its flow and duration", () => {
    const { dispatch, dispatched, advance } = setup();
    dispatch({ type: "CONNECT_REQUEST", name: "srv", config });
    advance(250);
    dispatch({ type: "CONNECT_SUCCESS", name: "srv", config, useOAuth: true });
    // The wrapped dispatch still forwards every action.
    expect(dispatched).toHaveLength(2);
    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith("server_connect_outcome", {
      outcome: "success",
      flow: "connect",
      hosted: true,
      transport: "http",
      duration_ms: 250,
    });
  });

  it("labels a reconnect failure with its slug and HTTP status", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "The MCP server responded with HTTP 404 Not Found.",
      normalized: { slug: "server/http_error", rawCode: 404 } as never,
    });
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      flow: "reconnect",
      error_slug: "server/http_error",
      http_status: 404,
    });
  });

  it("gives a failure that reached the client as text a slug and origin", () => {
    const { dispatch } = setup();
    dispatch({ type: "CONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "Upstream said no in an unfamiliar way",
    });
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      error_slug: "connect/unclassified",
      error_origin: "ambiguous",
    });
  });

  it("refiles the catch-all and keeps a classified slug's origin", () => {
    const { dispatch } = setup();
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "x",
      normalized: { slug: "internal/unknown", rawMessage: "x" } as never,
    });
    expect(lastProps()).toMatchObject({ error_slug: "connect/unclassified" });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "x",
      normalized: { slug: "auth/http_401", origin: "user_config" } as never,
    });
    expect(lastProps()).toMatchObject({
      error_slug: "auth/http_401",
      error_origin: "user_config",
    });
  });

  it("refiles a server block that has no slug", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "x",
      normalized: { rawMessage: "x" } as never,
    });
    expect(lastProps()).toMatchObject({ error_slug: "connect/unclassified" });
  });

  it.each([
    [
      "the client deadline",
      "Connection attempt timed out. Click Connect to retry.",
      undefined,
    ],
    ["a timeout slug", "x", "transport/etimedout"],
  ])("classifies %s as a timeout", (_name, error, slug) => {
    const { dispatch } = setup();
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error,
      ...(slug ? { normalized: { slug } as never } : {}),
    });
    expect(lastProps()).toMatchObject({
      outcome: "timeout",
      flow: "background",
    });
  });

  it.each([
    OAUTH_AUTHORIZATION_CANCELLED_MESSAGE,
    'Server "srv" requires authorization. Reconnect to sign in with OAuth.',
  ])("classifies %s as cancelled", (error) => {
    const { dispatch } = setup();
    dispatch({ type: "CONNECT_FAILURE", name: "srv", error });
    expect(lastProps()).toMatchObject({ outcome: "cancelled" });
  });

  it("records a disconnect during an attempt as cancelled, and ignores one without", () => {
    const { dispatch, advance } = setup();
    dispatch({ type: "DISCONNECT", name: "srv" });
    expect(trackMock).not.toHaveBeenCalled();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    advance(40);
    dispatch({ type: "DISCONNECT", name: "srv" });
    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(lastProps()).toEqual({
      outcome: "cancelled",
      flow: "reconnect",
      hosted: true,
      transport: "http",
      duration_ms: 40,
    });
  });

  it("emits nothing until an attempt ends, and never a name, URL or error text", () => {
    const { dispatch } = setup();
    dispatch({ type: "CONNECT_REQUEST", name: "srv", config });
    dispatch({ type: "CONNECT_CANCELLED", name: "srv", wasConnected: false });
    expect(trackMock).not.toHaveBeenCalled();
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "boom at https://secret.example.com",
    });
    const serialized = JSON.stringify(lastProps());
    expect(serialized).not.toContain("srv");
    expect(serialized).not.toContain("secret.example.com");
    expect(serialized).not.toContain("boom");
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      error_slug: "connect/unclassified",
    });
  });

  it("derives error_slug and http_status when CONNECT_FAILURE omits normalized", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "HTTP 401 Unauthorized",
    });
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      flow: "reconnect",
      error_slug: "auth/http_401",
      http_status: 401,
    });
  });

  it("maps hosted egress unresolvable-hostname messages to transport/enotfound", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error:
        'Server URL hostname "nonexistent.invalid" could not be resolved, so it cannot be checked for a safe address.',
    });
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      flow: "reconnect",
      error_slug: "transport/enotfound",
    });
  });

  it("derives a timeout outcome and error_slug from an ETIMEDOUT message without normalized", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "connect ETIMEDOUT 10.0.0.1:443",
    });
    expect(lastProps()).toMatchObject({
      outcome: "timeout",
      flow: "reconnect",
      error_slug: "transport/etimedout",
    });
  });

  it("falls back to connect/unclassified when both normalized and error message are empty", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "",
    });
    expect(lastProps()).toMatchObject({
      outcome: "failure",
      flow: "reconnect",
      error_slug: "connect/unclassified",
    });
  });

  it("omits error_slug and http_status for cancelled attempts", () => {
    const { dispatch } = setup();
    dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: OAUTH_AUTHORIZATION_CANCELLED_MESSAGE,
    });
    expect(lastProps()).toEqual({
      outcome: "cancelled",
      flow: "reconnect",
      hosted: true,
      transport: "http",
      duration_ms: 0,
    });
  });

  it("resolveConnectFailureNormalized preserves valid normalized blocks and classifies fallbacks", () => {
    const existing = describeError(new Error("HTTP 401 Unauthorized"), {
      surface: "mcpServer",
    });
    expect(resolveConnectFailureNormalized({ normalized: existing }, "x")).toBe(
      existing,
    );
    expect(resolveConnectFailureNormalized(existing, "x")).toBe(existing);
    expect(
      resolveConnectFailureNormalized(
        new Error("connect ECONNREFUSED 127.0.0.1:3000"),
      ).slug,
    ).toBe("transport/econnrefused");
    expect(
      resolveConnectFailureNormalized(undefined, "Something unexpected").slug,
    ).toBe("internal/unknown");
  });
});
