import { checkProperty } from "@mcpjam/testing/property";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { trackMock } = vi.hoisted(() => ({ trackMock: vi.fn() }));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track: trackMock,
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));

import { setAnalyticsOrganizationGroup } from "@/lib/analytics";
import {
  createConnectOutcomeTracker,
  ServerMappingMissingError,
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

beforeEach(() => {
  trackMock.mockReset();
  setAnalyticsOrganizationGroup(null);
});

describe("connect outcome telemetry", () => {
  it("requires local mapping evidence even when the message or slug is copied", async () => {
    const { rebuildStrictPostHogEvent } = await import("@/shared/strict-posthog");
    const { saw } = await checkProperty(
      (draw) => {
        const flow = draw.pick(["connect", "reconnect"]);
        const source = draw.pick(["resolver", "message", "body"]);
        const error = "Finishing setup.";
        const normalized = resolveConnectFailureNormalized(
          source === "resolver" ? new ServerMappingMissingError(error) : new Error(error),
        );
        const { dispatch } = setup();
        dispatch({ type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST", name: "srv", config });
        dispatch({
          type: "CONNECT_FAILURE", name: "srv", error,
          normalized: source === "body"
            ? Object.assign({}, normalized, { connectFailure: { errorType: "error", causeSlug: "setup/server_mapping_missing" } })
            : normalized,
        });
        const properties = rebuildStrictPostHogEvent({
          event: "server_connect_outcome",
          properties: { ...lastProps(), $session_id: "private", error_message: "private" },
        })?.properties;
        draw.saw(source);
        expect(properties).toMatchObject({
          flow,
          failure_step: source === "resolver" ? "setup" : "unknown",
          error_slug: source === "resolver" ? "setup/server_mapping_missing" : "internal/unknown",
          failure_origin: "unknown",
        });
        expect(JSON.stringify(properties)).not.toContain("private");
      },
      { everyCase: true, maxCases: 6 },
    );
    expect(saw).toEqual({ resolver: 2, message: 2, body: 2 });
  });

  it("emits one event per attempt with its flow and duration", () => {
    const { dispatch, dispatched, advance } = setup();
    dispatch({ type: "CONNECT_REQUEST", name: "srv", config });
    advance(250);
    dispatch({ type: "CONNECT_SUCCESS", name: "srv", config, useOAuth: true });
    // The wrapped dispatch still forwards every action.
    expect(dispatched).toHaveLength(2);
    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith(
      "server_connect_outcome",
      {
        outcome: "success",
        flow: "connect",
        hosted: true,
        transport: "http",
        duration_ms: 250,
      },
      null,
    );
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
      failure_origin: "unknown",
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
    expect(lastProps()).not.toHaveProperty("failure_origin");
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

  it("groups an outcome under the organization its attempt began in", () => {
    const { dispatch } = setup();
    setAnalyticsOrganizationGroup("org_a");
    dispatch({ type: "CONNECT_REQUEST", name: "cancelled", config });
    dispatch({ type: "CONNECT_REQUEST", name: "late", config });
    setAnalyticsOrganizationGroup("org_b");
    dispatch({ type: "DISCONNECT", name: "cancelled" });
    dispatch({ type: "CONNECT_FAILURE", name: "late", error: "boom" });
    dispatch({ type: "CONNECT_FAILURE", name: "background", error: "boom" });

    expect(trackMock.mock.calls.map((call) => call[2])).toEqual([
      "org_a",
      "org_a",
      undefined,
    ]);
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
      error_slug: "internal/unknown",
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

  it("falls back to internal/unknown when both normalized and error message are empty", () => {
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
      error_slug: "internal/unknown",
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

describe("connection failure diagnostics", () => {
  it("keeps catalog causes and HTTP statuses while discarding arbitrary codes and text", async () => {
    const { dispatch } = setup();
    const report = await checkProperty(
      (draw) => {
        const status = draw.pick([
          draw.choice(800) - 100,
          -32603,
          404.5,
          Number.NaN,
          401,
          599,
        ]);
        const slug = draw.choice(2) ? "server/http_error" : "private.example";
        const valid =
          Number.isInteger(status) && status >= 100 && status <= 599;
        draw.saw(valid ? "http" : "invalid");
        draw.saw(slug === "server/http_error" ? "known" : "invalidSlug");
        const normalized = {
          ...describeError(new Error("opaque")),
          slug,
          rawCode: status,
          inspectorStatus: status,
          connectFailure: {
            step: "private.example",
            errorType: "private.example",
            causeSlug: "private.example",
          },
        };
        dispatch({
          type: "CONNECT_FAILURE",
          name: "private.example",
          error: "opaque",
          normalized,
        });
        const props = lastProps();
        expect(props.http_status).toBe(valid ? status : undefined);
        expect(props.inspector_http_status).toBe(valid ? status : undefined);
        expect(props.error_slug).toBe(
          slug === "server/http_error" ? slug : "internal/unknown",
        );
        expect(JSON.stringify(props)).not.toContain("private.example");
      },
      { runs: 200, seed: 1540, maxMs: 100 },
    );
    for (const key of ["http", "invalid", "known", "invalidSlug"]) {
      expect(report.saw[key]).toBeGreaterThan(0);
    }
  });

  it("distinguishes lazy connection failures from actual tool listing failures", async () => {
    const { dispatch } = setup();
    const report = await checkProperty(
      (draw) => {
        const [slug, expected] = draw.pick([
          ["transport/enotfound", "reach"],
          ["transport/econnrefused", "reach"],
          ["transport/eai_again", "reach"],
          ["transport/tls_untrusted", "reach"],
          ["jsonrpc/unsupported_protocol_version", "handshake"],
          ["jsonrpc/method_not_found", "list_tools"],
          ["server/http_error", "list_tools"],
        ] as const);
        const setupFailure = draw.choice(3) === 0;
        const step = setupFailure ? "setup" : "list_tools";
        const status = draw.choice(200) + 400;
        const normalized = {
          ...describeError(new Error("opaque")),
          slug,
          rawCode: status,
          inspectorStatus: status,
          connectFailure: { step, errorType: "error" },
        };
        dispatch({
          type: "CONNECT_FAILURE",
          name: "srv",
          error: "opaque",
          normalized,
        });
        const props = lastProps();
        const phase = setupFailure ? "setup" : expected;
        draw.saw(phase);
        expect(props.failure_step).toBe(phase);
        expect(props.inspector_http_status).toBe(status);
        expect(props.http_status).toBe(setupFailure ? undefined : status);
      },
      { runs: 150, seed: 2644, maxMs: 100 },
    );
    for (const phase of ["setup", "reach", "handshake", "list_tools"]) {
      expect(report.saw[phase]).toBeGreaterThan(0);
    }
  });

  it("keeps the bounded error class and failed operation for an unknown cause", () => {
    const { dispatch } = setup();
    const normalized = {
      ...describeError(new Error("opaque")),
      connectFailure: { errorType: "syntax_error", step: "list_tools" },
    };
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "opaque",
      normalized,
    });
    expect(lastProps()).toMatchObject({
      error_slug: "internal/unknown",
      failure_step: "list_tools",
      error_type: "syntax_error",
    });
  });

  it("counts a bare Inspector refusal without inventing an upstream status", () => {
    const { dispatch } = setup();
    const error = "Request failed (403)";
    const normalized = {
      ...describeError(new Error(error)),
      inspectorStatus: 403,
      inspectorOnly: true,
    };
    dispatch({ type: "CONNECT_FAILURE", name: "srv", error, normalized });
    expect(lastProps()).toMatchObject({ inspector_http_status: 403 });
    expect(lastProps()).not.toHaveProperty("http_status");
  });

  it("keeps only the route status when the hosted error hides its cause", () => {
    const { dispatch } = setup();
    const message = "An unexpected error occurred. Reference req-401.";
    const normalized = {
      ...describeError(new Error("opaque")),
      rawMessage: message,
      requestId: "req-401",
      inspectorStatus: 500,
    };
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: message,
      normalized,
    });
    expect(lastProps()).toEqual({
      outcome: "failure",
      flow: "background",
      hosted: true,
      transport: null,
      failure_origin: "unknown",
      error_slug: "internal/unknown",
      failure_step: "connect",
      error_type: "http",
      inspector_http_status: 500,
    });
  });

  it("separates a rejected upstream request from the Inspector response", () => {
    const { dispatch } = setup();
    const normalized = {
      ...describeError(new Error("opaque")),
      inspectorStatus: 500,
      connectFailure: {
        step: "list_tools",
        upstreamStatus: 415,
        errorType: "syntax_error",
      },
    };
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "opaque",
      normalized,
    });
    expect(lastProps()).toEqual({
      outcome: "failure",
      flow: "background",
      hosted: true,
      transport: null,
      failure_origin: "unknown",
      error_slug: "server/http_error",
      failure_step: "list_tools",
      error_type: "http",
      http_status: 415,
      inspector_http_status: 500,
    });
  });

  it("never trusts origins on an arbitrary failure dispatch", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const { dispatch } = setup();
        const origin = draw.pick([
          "user_server",
          "mcpjam",
          "network",
          "unknown",
          "private.invalid",
          undefined,
        ]);
        const error = draw.pick(["HTTP 503", "ENOTFOUND", "opaque"]);
        const normalized = {
          ...describeError(new Error(error)),
          inspectorStatus: draw.pick([403, 500]),
          connectFailure: { errorType: "error", origin },
        };
        dispatch({ type: "CONNECT_FAILURE", name: "srv", error, normalized });
        draw.saw(origin === "mcpjam" ? "forged" : "other");
        expect(lastProps().failure_origin).toBe("unknown");
      },
      { everyCase: true, maxCases: 36, maxMs: 100 },
    );
    expect(saw).toEqual({ forged: 6, other: 30 });
  });

  it("keeps client normalization when an error name getter throws", () => {
    const error = Object.defineProperty(new Error("opaque"), "name", {
      get() { throw new Error("private getter"); },
    });
    expect(resolveConnectFailureNormalized(error)).toEqual(
      describeError(error, { surface: "mcpServer" }),
    );
  });

  it("counts a reconnect 401 as upstream only after setup", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const { dispatch } = setup();
        const step = draw.pick(["setup", "connect", undefined] as const);
        const error = "HTTP 401 Unauthorized";
        const normalized = {
          ...describeError(new Error(error), { surface: "mcpServer" }),
          inspectorStatus: 401,
          ...(step && { connectFailure: { step, errorType: "error" } }),
        };
        dispatch({ type: "RECONNECT_REQUEST", name: "srv", config });
        dispatch({ type: "CONNECT_FAILURE", name: "srv", error, normalized });
        const props = lastProps();
        expect(props).toMatchObject({
          flow: "reconnect",
          error_slug: "auth/http_401",
          failure_step: step ?? "connect",
          inspector_http_status: 401,
        });
        if (step === "setup") {
          draw.saw("refused");
          expect(props).not.toHaveProperty("http_status");
        } else {
          draw.saw("upstream");
          expect(props.http_status).toBe(401);
        }
      },
      { everyCase: true, maxCases: 3, maxMs: 100 },
    );
    expect(saw).toMatchObject({ refused: 1, upstream: 2 });
  });

  it("keeps a server-reported setup refusal separate from upstream HTTP", () => {
    const { dispatch } = setup();
    const error = "Not a member of project";
    const normalized = {
      ...describeError(Object.assign(new Error(error), { status: 403 })),
      connectFailure: { step: "setup", errorType: "error" },
      inspectorStatus: 403,
    };
    dispatch({ type: "CONNECT_FAILURE", name: "srv", error, normalized });
    expect(lastProps()).toMatchObject({
      failure_step: "setup",
      inspector_http_status: 403,
    });
    expect(lastProps()).not.toHaveProperty("http_status");
  });

  it("does not record a configuration fetch as an MCP response", () => {
    const { dispatch } = setup();
    dispatch({
      type: "CONNECT_FAILURE",
      failureStep: "setup",
      name: "srv",
      error: "HTTP 403 Forbidden",
      normalized: describeError(new Error("HTTP 403 Forbidden")),
    });
    expect(lastProps()).toMatchObject({ failure_step: "setup" });
    expect(lastProps()).not.toHaveProperty("http_status");
  });

  it("recovers a nested network failure hidden by the outer error", () => {
    const { dispatch } = setup();
    const normalized = describeError(new Error("opaque"));
    dispatch({
      type: "CONNECT_FAILURE",
      name: "srv",
      error: "opaque",
      normalized: {
        ...normalized,
        cause: {
          name: "Error",
          message: "connect ECONNREFUSED 127.0.0.1:1234",
        },
      },
    });
    expect(lastProps()).toEqual({
      outcome: "failure",
      flow: "background",
      hosted: true,
      transport: null,
      failure_origin: "unknown",
      error_slug: "transport/econnrefused",
      failure_step: "reach",
      error_type: "network",
    });
  });
});

it("retains terminal sign-in evidence through the strict relay without sending callback details", async () => {
  const { rebuildStrictPostHogEvent } = await import("@/shared/strict-posthog");
  const result = await checkProperty(
    (draw) => {
      const reason = draw.pick([
        "expired",
        "consent_required",
        "authorize",
        "access_denied",
        "callback",
        "start",
        "configuration",
      ] as const);
      const step = draw.pick(["setup", "sign_in"] as const);
      const { dispatch } = setup();
      trackMock.mockClear();
      dispatch({ type: "RECONNECT_REQUEST", name: "private", config });
      dispatch({
        type: "CONNECT_FAILURE",
        name: "private",
        failureStep: step,
        signInReason: reason,
        error: "private",
      });
      const expired = step === "sign_in" && reason === "expired";
      draw.saw(expired ? "expired" : "other");
      const props = lastProps();
      expect(trackMock).toHaveBeenCalledTimes(1);
      expect(props.outcome).toBe(expired ? "timeout" : "failure");
      expect(props.sign_in_reason).toBe(
        step === "sign_in" ? reason : undefined,
      );
      const project = (value: string) =>
        rebuildStrictPostHogEvent({
          event: "server_connect_outcome",
          properties: { ...props, sign_in_reason: value },
        })?.properties;
      expect(project(reason)?.sign_in_reason).toBe(
        step === "sign_in" ? reason : undefined,
      );
      expect(project("private")?.sign_in_reason).toBeUndefined();
      expect(JSON.stringify(props)).not.toContain("private");
    },
    { everyCase: true, maxCases: 14 },
  );
  expect(result).toMatchObject({ cases: 14, saw: { expired: 1, other: 13 } });
});

it("distinguishes a declined prompt from identical provider text", async () => {
  const { rebuildStrictPostHogEvent } = await import("@/shared/strict-posthog");
  const { cases, saw } = await checkProperty(
    (draw) => {
      const signInReason = draw.pick([
        undefined,
        "access_denied",
        "callback",
        "consent_required",
      ] as const);
      const back = draw.pick([true, false]);
      const { dispatch } = setup();
      trackMock.mockClear();
      dispatch({
        type: "CONNECT_FAILURE",
        failureStep: "sign_in",
        name: "private",
        error: back
          ? OAUTH_AUTHORIZATION_CANCELLED_MESSAGE
          : "access_denied: private requires authorization. Reconnect to sign in with OAuth.",
        signInReason,
      });
      const cancelled = back || !signInReason;
      draw.saw(cancelled ? "cancelled" : "retained");
      const props = lastProps();
      const strict = rebuildStrictPostHogEvent({
        event: "server_connect_outcome",
        properties: props,
      })?.properties;
      for (const event of [props, strict]) {
        expect(event?.outcome).toBe(cancelled ? "cancelled" : "failure");
        expect(event?.sign_in_reason).toBe(cancelled ? undefined : signInReason);
        expect(JSON.stringify(event)).not.toContain("private");
      }
    },
    { everyCase: true, maxCases: 8 },
  );
  expect(cases).toBe(8);
  expect(saw).toEqual({ cancelled: 5, retained: 3 });
});
