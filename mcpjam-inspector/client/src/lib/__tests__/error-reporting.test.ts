import { checkProperty } from "@mcpjam/testing/property";
import {
  BROWSER_SENTRY_CATALOG,
  rebuildSentryEvent,
} from "../../../../shared/strict-sentry";
import { useSessionRefreshStore } from "@/stores/session-refresh-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `vi.hoisted` because both vi.mock factories are lifted above these
// declarations.
const { captureException, posthogCaptureException } = vi.hoisted(() => ({
  captureException: vi.fn(),
  posthogCaptureException: vi.fn(),
}));

vi.mock("@sentry/react", () => ({ captureException }));
vi.mock("posthog-js", () => ({
  default: { captureException: posthogCaptureException },
}));

// Default the surface ON so the existing assertions exercise the full
// fan-out; the gated cases re-mock below.
vi.mock("../session-privacy", () => ({
  isErrorCaptureSurface: () => true,
  isCredentialBearingPath: () => false,
}));

import { ConvexError } from "convex/values";

import { reportCaught, reportPossiblyOurFailure } from "../error-reporting";

// A refusal is not a defect. The backend says so explicitly with
// `kind: 'forbidden'`; everything else — including a Convex error that carries
// no kind, and the `Server Error` string a production deployment substitutes
// for a plain throw — is still a defect until proven otherwise.
describe("authorization refusals", () => {
  beforeEach(() => {
    captureException.mockReset();
    posthogCaptureException.mockReset();
  });

  it("drops a forbidden ConvexError before it reaches either sink", () => {
    reportCaught(
      new ConvexError({
        kind: "forbidden",
        message: "Not a member of this organization",
      }),
      { source: "react_boundary:integrations_github_checks" },
    );

    expect(captureException).not.toHaveBeenCalled();
    expect(posthogCaptureException).not.toHaveBeenCalled();
  });

  it("drops a signed-out session refusal before it reaches either sink", () => {
    reportCaught(
      new ConvexError({
        kind: "session_revoked",
        message: "Authentication required",
      }),
      { source: "convex_query_subscription" },
    );

    expect(captureException).not.toHaveBeenCalled();
    expect(posthogCaptureException).not.toHaveBeenCalled();
  });

  it("drops an unauthenticated refusal before it reaches either sink", () => {
    // What a live subscription gets when Convex re-runs it between an auth
    // clear and the re-auth that follows (PLB-159).
    reportCaught(
      new ConvexError({
        kind: "unauthenticated",
        message: "Authentication required",
      }),
      { source: "convex_query_subscription" },
    );

    expect(captureException).not.toHaveBeenCalled();
    expect(posthogCaptureException).not.toHaveBeenCalled();
  });

  it("still reports a ConvexError that is not a refusal", () => {
    reportCaught(new ConvexError({ kind: "rate_limited" }), {
      source: "unit",
    });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
  });

  // The three payload shapes nearest the guard's edge. `null` is why the check
  // null-tests before reading `.kind` (`typeof null` is `"object"`), and an
  // absent or empty `kind` is the "carries no kind" case called out above.
  // Empty string earns its own case: a `kind` match rewritten as a substring
  // test would swallow it silently, since every string contains `""`.
  it("still reports a ConvexError whose payload is null", () => {
    reportCaught(new ConvexError(null), { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
  });

  it("still reports a ConvexError that carries no kind", () => {
    reportCaught(new ConvexError({}), { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
  });

  it("still reports a ConvexError whose kind is empty", () => {
    reportCaught(new ConvexError({ kind: "" }), { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
  });

  it("still reports the masked production throw", () => {
    reportCaught(new Error("[CONVEX Q(a:b)] Server Error"), {
      source: "unit",
    });

    expect(captureException).toHaveBeenCalledTimes(1);
  });
});

describe("reportCaught", () => {
  beforeEach(() => {
    captureException.mockReset();
    posthogCaptureException.mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  it("sends the error to both sinks exactly once", () => {
    const error = new Error("boom");
    reportCaught(error, { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({ level: "error", tags: { source: "unit" } }),
    );
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({ source: "unit" }),
    );
  });

  it("normalizes non-Error throws into an Error", () => {
    reportCaught("just a string", { source: "unit" });
    const [captured] = captureException.mock.calls[0];
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe("just a string");
  });

  it("tags the Convex request id so a screenshot reaches the real stack", () => {
    // The id the toast shows as `Reference <id>` is the same one the Convex
    // dashboard's logs page searches by, and the same one the backend's own
    // Sentry events carry. Tagging (not `extra`) because a tag is indexed:
    // support looks the issue up BY this value.
    reportCaught(
      new Error(
        "[CONVEX M(members:invite)] [Request ID: da0bbc6cf9261481] Server Error",
      ),
      { source: "share_project_dialog_invite" },
    );

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: {
          source: "share_project_dialog_invite",
          convex_request_id: "da0bbc6cf9261481",
        },
      }),
    );
    expect(posthogCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ convex_request_id: "da0bbc6cf9261481" }),
    );
  });

  it("leaves the tags alone when there is no request id", () => {
    reportCaught(new Error("boom"), { source: "unit" });

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tags: { source: "unit" } }),
    );
  });

  it("merges caller tags but never lets one rename the call site", () => {
    reportCaught(new Error("boom"), {
      source: "unit",
      tags: { surface: "share_project_dialog", source: "spoofed" },
    });

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: { source: "unit", surface: "share_project_dialog" },
      }),
    );
  });

  it("still drops a forbidden ConvexError, request id or not", () => {
    // A refusal stays quiet even though it carries an id: the id exists to
    // explain incidents, and a refusal is not one.
    const refusal = new ConvexError({
      kind: "forbidden",
      message: "Not a member of this organization",
    });
    refusal.message = "[Request ID: da0bbc6cf9261481] Uncaught ConvexError";

    reportCaught(refusal, { source: "share_project_dialog_change_role" });

    expect(captureException).not.toHaveBeenCalled();
    expect(posthogCaptureException).not.toHaveBeenCalled();
  });

  it("carries level and extra through", () => {
    reportCaught(new Error("x"), {
      source: "unit",
      level: "warning",
      extra: { step: 3 },
    });
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: "warning", extra: { step: 3 } }),
    );
  });

  it("reports to Sentry but NOT PostHog on a non-capture surface", async () => {
    // `capture_exceptions: false` only disables posthog-js's automatic
    // window.onerror handler — an explicit captureException still sends. A
    // self-hosted npx/Docker install must not ship caught errors.
    vi.resetModules();
    vi.doMock("../session-privacy", () => ({
      isErrorCaptureSurface: () => false,
      isCredentialBearingPath: () => false,
    }));
    const mod = await import("../error-reporting");

    mod.reportCaught(new Error("boom"), { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).not.toHaveBeenCalled();
    vi.doUnmock("../session-privacy");
  });

  it("does not send to PostHog from a credential-bearing path", async () => {
    vi.resetModules();
    vi.doMock("../session-privacy", () => ({
      isErrorCaptureSurface: () => true,
      isCredentialBearingPath: () => true,
    }));
    const mod = await import("../error-reporting");

    mod.reportCaught(new Error("boom"), { source: "unit" });

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).not.toHaveBeenCalled();
    vi.doUnmock("../session-privacy");
  });

  it("never throws when a sink is broken", () => {
    captureException.mockImplementation(() => {
      throw new Error("sentry is down");
    });
    posthogCaptureException.mockImplementation(() => {
      throw new Error("posthog is blocked");
    });

    expect(() =>
      reportCaught(new Error("x"), { source: "unit" }),
    ).not.toThrow();
  });

  it("never throws when the surface gate itself throws", async () => {
    // This runs inside componentDidCatch, where throwing would escape the
    // boundary that just caught something. Fail closed: no PostHog send.
    vi.resetModules();
    vi.doMock("../session-privacy", () => ({
      isErrorCaptureSurface: () => {
        throw new Error("config module was mocked away");
      },
      isCredentialBearingPath: () => false,
    }));
    const mod = await import("../error-reporting");

    expect(() =>
      mod.reportCaught(new Error("x"), { source: "unit" }),
    ).not.toThrow();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).not.toHaveBeenCalled();
    vi.doUnmock("../session-privacy");
  });
});

describe("reportPossiblyOurFailure — server-attached normalization", () => {
  it("honors a normalized block the server attached to the error", () => {
    // A hosted route classifies the real failure with the error object in
    // hand. By the time it lands here it is a `WebApiError` whose message is
    // an HTTP status line, and `describeError` does not look at `.normalized`
    // — so re-describing the wrapper resolves `ambiguous` and the strict gate
    // drops a failure the server called ours outright.
    const error = Object.assign(new Error("HTTP 500"), {
      normalized: {
        slug: "internal/unknown",
        title: "Unexpected error",
        oneLine: "Something failed inside MCPJam.",
        likelyCauses: [],
        nextSteps: [],
        docsAnchor: "/troubleshooting/error-codes",
        severity: "error",
        rawMessage: "bundler crashed",
        origin: "mcpjam",
      },
    });

    expect(reportPossiblyOurFailure(error, { source: "execute_tool" })).toBe(
      true,
    );
  });

  it("reports a refusal as NOT sent, even when the block claims it is ours", () => {
    // The return value is the gate callers assert on. `reportCaught` drops a
    // refusal downstream, so without its own check this would answer `true`
    // for something it never sent.
    const error = Object.assign(new ConvexError({ kind: "forbidden" }), {
      normalized: {
        slug: "internal/unknown",
        title: "Unexpected error",
        oneLine: "Something failed inside MCPJam.",
        likelyCauses: [],
        nextSteps: [],
        docsAnchor: "/troubleshooting/error-codes",
        severity: "error",
        rawMessage: "refused",
        origin: "mcpjam",
      },
    });

    expect(reportPossiblyOurFailure(error, { source: "execute_tool" })).toBe(
      false,
    );
    expect(captureException).not.toHaveBeenCalled();
  });

  it("ignores a PARTIAL attached block, even one claiming to be ours", () => {
    // The dangerous shape is not a garbage one — it is a half-formed block
    // carrying `origin: "mcpjam"`, which would page on the strength of one
    // proxy-controlled string and then read `undefined` for everything else.
    const error = Object.assign(new Error("HTTP 500"), {
      normalized: { slug: "internal/unknown", origin: "mcpjam" },
    });

    expect(reportPossiblyOurFailure(error, { source: "execute_tool" })).toBe(
      false,
    );
  });

  it("falls back to describeError when the normalized getter throws", () => {
    // Reporting runs on a path that is already handling a failure; a hostile
    // getter must not suppress an otherwise classifiable one.
    const error = new Error("HTTP 500");
    Object.defineProperty(error, "normalized", {
      get() {
        throw new Error("trap");
      },
    });

    expect(() =>
      reportPossiblyOurFailure(error, { source: "execute_tool" }),
    ).not.toThrow();
  });
});

describe("query correlation", () => {
  it("keeps only first-party query and reporter names through repeated strict sends", async () => {
    const result = await checkProperty(
      (draw) => {
        const query = draw.pick([
          "users:getCurrentUser",
          "chatSessions:getSession",
          "serverCatalogQueries:searchCatalogServers",
        ]);
        const knownQuery = draw.pick([true, false]);
        const knownSource = draw.pick([true, false]);
        const source = "convex_query_subscription";
        const suffix = "PRIVATE_" + draw.choice(10000);
        const tags = {
          source: knownSource ? source : source + suffix,
          convex_function: knownQuery ? query : query + suffix,
        };
        draw.saw(knownQuery ? "known" : "unknown");
        draw.saw(knownSource ? "reporter" : "other");
        const event = {
          tags,
          exception: { values: [{ type: "Error", value: suffix }] },
          fingerprint: [suffix],
        };
        const strict = rebuildSentryEvent(event, BROWSER_SENTRY_CATALOG);
        expect(strict.tags).toEqual({
          stack_state: "missing",
          ...(knownQuery ? { convex_function: query } : {}),
          ...(knownSource ? { source } : {}),
        });
        expect(strict.exception.values[0].value).toBe(
          knownQuery ? query : knownSource ? source : "Error",
        );
        expect(strict.fingerprint).toEqual([
          "{{ default }}",
          "Error",
          ...(knownQuery ? [query] : []),
        ]);
        expect(JSON.stringify(strict)).not.toContain(suffix);
        expect(rebuildSentryEvent(strict, BROWSER_SENTRY_CATALOG)).toEqual(strict);
      },
      { runs: 100, seed: 2644, maxMs: 100 },
    );
    for (const key of ["known", "unknown", "reporter", "other"])
      expect(result.saw[key]).toBeGreaterThan(0);
  });

  it("enriches and sanitizes both sinks and suppresses repeat boundary reports", () => {
    captureException.mockReset();
    posthogCaptureException.mockReset();
    const error = new Error(
      "[CONVEX Q(scenarios:listScenarios)] [Request ID: c0ffee] Server Error\nArguments: SECRET",
    );
    reportCaught(error, {
      source: "convex_query_subscription",
      queryBackend: "example.convex.cloud",
      extra: { args: "SECRET" },
    });
    reportCaught(error, {
      source: "route_error_element",
      queryBackend: "example.convex.cloud",
    });
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(posthogCaptureException).toHaveBeenCalledTimes(1);
    expect(captureException.mock.calls[0][1].tags).toMatchObject({
      request_id: "c0ffee",
      convex_function: "scenarios:listScenarios",
      convex_backend: "example.convex.cloud",
    });
    const [reported, context] = captureException.mock.calls[0];
    const strict = rebuildSentryEvent(
      { ...context, exception: { values: [{ type: reported.name, value: reported.message }] } },
      BROWSER_SENTRY_CATALOG,
    );
    expect(strict.tags).toEqual({
      stack_state: "missing",
      source: "convex_query_subscription",
      convex_function: "scenarios:listScenarios",
    });
    expect(strict.exception.values[0].value).toBe("scenarios:listScenarios");
    expect(strict.fingerprint).toEqual(["{{ default }}", "Error", "scenarios:listScenarios"]);
    expect(JSON.stringify(strict)).not.toMatch(/SECRET|example.convex.cloud|c0ffee/);
    expect(captureException.mock.calls[0][0].message).not.toContain("SECRET");
    expect(JSON.stringify(captureException.mock.calls)).not.toContain("SECRET");
    expect(JSON.stringify(posthogCaptureException.mock.calls)).not.toContain(
      "SECRET",
    );
    reportCaught(error, {
      source: "convex_query_subscription",
      queryBackend: "another.convex.cloud",
    });
    expect(captureException).toHaveBeenCalledTimes(2);
  });
});

describe("auth recovery correlation", () => {
  it("keeps backend request IDs and adds the current recovery ID", async () => {
    captureException.mockReset();
    useSessionRefreshStore.setState({
      recoveryId: "test-recovery",
      recoveryAt: Date.now(),
    });
    reportCaught(
      new Error(
        "[CONVEX Q(hosts:getHost)] [Request ID: abc123def4567890] Server Error",
      ),
      {
        source: "convex_query_subscription",
        queryBackend: "test.convex.cloud",
      },
    );
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: expect.objectContaining({
          auth_recovery_id: "test-recovery",
          request_id: "abc123def4567890",
          convex_backend: "test.convex.cloud",
        }),
      }),
    );
    useSessionRefreshStore.setState({ recoveryId: null, recoveryAt: 0 });
  });
});
