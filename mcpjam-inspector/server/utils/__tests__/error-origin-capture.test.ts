import { enableMockTelemetry } from "../../test/support/mock-telemetry.js";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { describeError, describeAsSlug } from "@mcpjam/sdk";

vi.mock("@sentry/node", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

import * as Sentry from "@sentry/node";
import {
  ensureStampable,
  isOriginCaptureHandled,
  markOriginCaptureHandled,
  maybeCaptureOriginError,
} from "../error-origin-capture.js";

enableMockTelemetry();

const captureException = vi.mocked(Sentry.captureException);

/** A normalized error pinned to a slug, so tests assert policy, not the resolver. */
function normalizedFor(slug: string) {
  return describeAsSlug(slug, new Error(`synthetic ${slug}`));
}

beforeEach(() => {
  captureException.mockClear();
});

describe("maybeCaptureOriginError capture policy", () => {
  it("captures MCPJam-origin errors", () => {
    const error = new Error("stateless tool header discovery");
    const decision = maybeCaptureOriginError(
      error,
      normalizedFor("sdk/not_yet_supported_in_stateless"),
      { source: "web.mapRuntimeError" },
    );

    expect(decision.origin).toBe("mcpjam");
    expect(decision.captured).toBe(true);
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["user_config", "transport/econnrefused"],
    ["user_server", "jsonrpc/internal_error"],
  ])("never captures %s errors", (_origin, slug) => {
    const decision = maybeCaptureOriginError(new Error("x"), normalizedFor(slug), {
      source: "mcp.jsonError",
    });

    expect(decision.captured).toBe(false);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("does not capture ambiguous errors — they are measured in Axiom, not paged on", () => {
    // The whole timeout/reset/fetch-failure family lands here, and on hosted it
    // is dominated by flaky user servers. Capturing it would rebuild the noise
    // problem this helper exists to remove.
    for (const slug of [
      "transport/etimedout",
      "transport/econnreset",
      "transport/fetch_failed",
      "jsonrpc/connection_closed",
      "internal/unknown",
    ]) {
      const decision = maybeCaptureOriginError(new Error("x"), normalizedFor(slug), {
        source: "mcp.chat-v2.stream",
      });
      expect(decision.origin, slug).toBe("ambiguous");
      expect(decision.captured, slug).toBe(false);
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  it("treats a missing normalized block as ambiguous rather than crashing", () => {
    const decision = maybeCaptureOriginError(new Error("x"), undefined, {
      source: "app.onError",
    });

    expect(decision.origin).toBe("ambiguous");
    expect(decision.captured).toBe(false);
  });

  it("wraps a non-Error throw so Sentry still gets an exception", () => {
    maybeCaptureOriginError(
      "just a string",
      normalizedFor("sdk/not_yet_supported_in_stateless"),
      { source: "web.mapRuntimeError" },
    );

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException.mock.calls[0]![0]).toBeInstanceOf(Error);
  });
});

describe("mcpjam_internal boundary", () => {
  it("promotes ambiguous to a capture", () => {
    const decision = maybeCaptureOriginError(
      new Error("something broke in our handler"),
      normalizedFor("internal/unknown"),
      { source: "mcp.chat-v2.request", boundary: "mcpjam_internal" },
    );

    expect(decision.origin).toBe("mcpjam");
    expect(decision.captured).toBe(true);
  });

  it("does not promote a request its caller aborted", () => {
    // A closed tab or a cancelled run reaches every reporting path as an
    // `AbortError` that classifies `internal/unknown` (INSPECTOR-ELECTRON-107).
    const controller = new AbortController();
    controller.abort();
    for (const boundary of [
      "mcpjam_internal",
      "mcpjam_request_construction",
    ] as const) {
      const decision = maybeCaptureOriginError(
        controller.signal.reason,
        normalizedFor("internal/unknown"),
        { source: "mcp.chat-v2.request", boundary },
      );
      expect(decision, boundary).toMatchObject({
        origin: "ambiguous",
        captured: false,
      });
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  it("still promotes a timeout, which can be our own deadline", () => {
    const decision = maybeCaptureOriginError(
      new DOMException("The operation timed out.", "TimeoutError"),
      normalizedFor("internal/unknown"),
      { source: "mcp.chat-v2.request", boundary: "mcpjam_internal" },
    );

    expect(decision.captured).toBe(true);
  });

  it("does NOT overrule positive evidence about a user-owned failure", () => {
    // A boundary declaration says "the hop was ours". It must not turn an
    // ECONNREFUSED against the user's own MCP server into a page.
    for (const slug of ["transport/econnrefused", "jsonrpc/internal_error"]) {
      const decision = maybeCaptureOriginError(new Error("x"), normalizedFor(slug), {
        source: "mcp.chat-v2.request",
        boundary: "mcpjam_internal",
      });
      expect(decision.captured, slug).toBe(false);
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  it("does not page the guest input cap the stream handler reports at this hop", () => {
    // A 413 is not a recognized denial, so the backend-stream site still
    // declares `mcpjam_internal`. The slug's `user_config` origin keeps it off
    // Sentry.
    const decision = maybeCaptureOriginError(
      new Error("guest_input_too_large"),
      normalizedFor("account/guest_input_too_large"),
      { source: "mcp.chat-v2.backend-stream", boundary: "mcpjam_internal" },
    );

    expect(decision.captured).toBe(false);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("does not page a model with no private provider at this hop", () => {
    const decision = maybeCaptureOriginError(
      new Error("policy_no_zdr_endpoint"),
      normalizedFor("provider/no_zdr_endpoint"),
      {
        source: "route:mcp.chat-v2.backend-stream",
        boundary: "mcpjam_internal",
      },
    );

    expect(decision.captured).toBe(false);
    expect(captureException).not.toHaveBeenCalled();
  });
});

describe("mcpjam_request_construction boundary", () => {
  it("promotes a header mismatch, which is a verdict on OUR wire format", () => {
    // Per 2026-07-28 §Server Validation the server MUST answer -32020 when the
    // mirrored headers disagree with the body, and MCPJam builds those headers.
    // The slug stays `ambiguous` in the catalog because the same signal is a
    // deliberate outcome under the non-conforming-client knob — only the call
    // site can rule that out, so the promotion is a declaration, not a default.
    const decision = maybeCaptureOriginError(
      new Error("Header mismatch: Mcp-Name 'foo' does not match body 'bar'"),
      normalizedFor("jsonrpc/header_mismatch"),
      {
        source: "route:mcp.bridge.rpc",
        boundary: "mcpjam_request_construction",
      },
    );

    expect(decision.origin).toBe("mcpjam");
    expect(decision.captured).toBe(true);
  });

  it("tags the capture with its own boundary, not mcpjam_internal", () => {
    // A triager must be able to tell "our infrastructure broke" from "our wire
    // format was wrong" — they have different owners and different fixes.
    maybeCaptureOriginError(
      new Error("header mismatch"),
      normalizedFor("jsonrpc/header_mismatch"),
      {
        source: "route:mcp.bridge.rpc",
        boundary: "mcpjam_request_construction",
      },
    );

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException.mock.calls[0][1]).toMatchObject({
      tags: { error_boundary: "mcpjam_request_construction" },
    });
  });

  it("does NOT overrule positive evidence either", () => {
    const decision = maybeCaptureOriginError(
      new Error("x"),
      normalizedFor("transport/econnrefused"),
      {
        source: "route:mcp.bridge.rpc",
        boundary: "mcpjam_request_construction",
      },
    );

    expect(decision.captured).toBe(false);
    expect(captureException).not.toHaveBeenCalled();
  });
});

describe("capture dedupe", () => {
  it("captures an MCPJam error only once across repeated calls", () => {
    const error = new Error("ours");
    const normalized = normalizedFor("sdk/not_yet_supported_in_stateless");

    const first = maybeCaptureOriginError(error, normalized, {
      source: "web.mapRuntimeError",
    });
    const second = maybeCaptureOriginError(error, normalized, {
      source: "mcp.localRouteError",
    });

    expect(first.captured).toBe(true);
    expect(second.captured).toBe(false);
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("stamps declined errors too, so a later logger.error cannot re-capture them", () => {
    // This is the noise half of the fix: routes log an error and then serialize
    // the same object into an envelope. If only captured errors were stamped,
    // every user-fault failure the policy just declined would be picked back up
    // by `logger.error`'s unconditional capture.
    const error = new Error("their server is down");
    maybeCaptureOriginError(error, normalizedFor("transport/econnrefused"), {
      source: "mcp.jsonError",
    });

    expect(isOriginCaptureHandled(error)).toBe(true);
  });

  it("sees a stamp through a cause chain", () => {
    const original = new Error("root");
    markOriginCaptureHandled(original);
    const wrapper = new Error("wrapped", { cause: original });

    expect(isOriginCaptureHandled(wrapper)).toBe(true);
  });

  it("sees a stamp on a memoized normalized block after the error identity changed", () => {
    const normalized = describeError(new Error("boom"));
    markOriginCaptureHandled(normalized);

    expect(isOriginCaptureHandled({ normalized })).toBe(true);
  });

  it("traverses a cyclic cause chain and still terminates", () => {
    const a: { cause?: unknown } = new Error("a");
    const b: { cause?: unknown } = new Error("b");
    a.cause = b;
    b.cause = a;

    expect(isOriginCaptureHandled(a)).toBe(false);

    // Stamping INSIDE the cycle is what makes this test able to fail: without
    // it, the depth cap alone would return false and the `seen` guard would be
    // untested.
    markOriginCaptureHandled(b);
    expect(isOriginCaptureHandled(a)).toBe(true);
  });

  it("wraps a frozen error so the decision is not silently lost", () => {
    // A frozen error is an object, so it passes the stampable type guard, but
    // `defineProperty` cannot attach anything to it — the decision would be
    // invisible to `logger.error` exactly as it is for a primitive.
    const frozen = Object.freeze(new Error("frozen upstream error"));
    const wrapped = ensureStampable(frozen);

    expect(wrapped).not.toBe(frozen);
    markOriginCaptureHandled(wrapped);
    expect(isOriginCaptureHandled(wrapped)).toBe(true);
    // The original stays reachable for anything walking the chain.
    expect((wrapped as Error & { cause?: unknown }).cause).toBe(frozen);
    expect((wrapped as Error).message).toBe("frozen upstream error");
  });

  it("returns an ordinary error unchanged — identity matters for the walk", () => {
    const error = new Error("ordinary");
    expect(ensureStampable(error)).toBe(error);
  });

  it("treats unstampable values as unhandled rather than throwing", () => {
    expect(isOriginCaptureHandled(undefined)).toBe(false);
    expect(isOriginCaptureHandled("a string throw")).toBe(false);
    expect(() => markOriginCaptureHandled(Object.freeze(new Error("f")))).not.toThrow();
  });

  it("keeps the stamp non-enumerable so it never reaches a JSON body", () => {
    const error = new Error("ours") as Error & { extra?: string };
    error.extra = "kept";
    markOriginCaptureHandled(error);

    expect(Object.keys(error)).toEqual(["extra"]);
    expect(JSON.stringify({ ...error })).not.toContain("Capture");
  });
});

describe("hostile error values", () => {
  /** A proxy that throws from every trap the stamp walk touches. */
  function hostileProxy(): unknown {
    return new Proxy(new Error("hostile"), {
      get() {
        throw new Error("trap: get");
      },
      isExtensible() {
        throw new Error("trap: isExtensible");
      },
      defineProperty() {
        throw new Error("trap: defineProperty");
      },
    });
  }

  it("does not throw out of ensureStampable", () => {
    // This runs BEFORE the Axiom row is written. A throw escaping here would
    // lose the whole report, and a failure whose diagnostics vanish is worse
    // than one recorded twice.
    expect(() => ensureStampable(hostileProxy())).not.toThrow();
  });

  it("reports a hostile value as NOT handled rather than throwing", () => {
    // Called from inside `logger.error`. Throwing would take out the logging
    // of the original failure and replace it with one from the dedupe check.
    expect(() => isOriginCaptureHandled(hostileProxy())).not.toThrow();
    expect(isOriginCaptureHandled(hostileProxy())).toBe(false);
  });

  it("does not throw out of markOriginCaptureHandled", () => {
    expect(() => markOriginCaptureHandled(hostileProxy())).not.toThrow();
  });

  it("survives a hostile value in the middle of a cause chain", () => {
    const outer = new Error("outer", { cause: hostileProxy() });

    expect(() => isOriginCaptureHandled(outer)).not.toThrow();
  });
});
