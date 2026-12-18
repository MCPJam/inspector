import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../route-error-report.js", () => ({
  reportRouteFailure: vi.fn(() => ({
    normalized: { slug: "transport/fetch_failed" },
    origin: "ambiguous",
  })),
}));

const requestEvent = vi.fn();
const systemEvent = vi.fn();
vi.mock("../request-logger.js", () => ({
  getRequestLogger: vi.fn(() => ({ event: requestEvent })),
  getSystemLogger: vi.fn(() => ({ event: systemEvent })),
}));

import { reportRouteFailure } from "../route-error-report.js";
import { buildStrictLogRow } from "../../../shared/strict-log.js";
import {
  createRequestStreamFailureReporter,
  createSystemStreamFailureReporter,
  oncePerTurn,
  type StreamFailureEvent,
} from "../stream-failure-reporter.js";

const failure = (over: Partial<StreamFailureEvent> = {}): StreamFailureEvent => ({
  message: "[test] turn failed",
  error: new Error("upstream reset"),
  source: "mcp.chat-v2.engine-step",
  hop: "user_server_hop",
  transport: "http_stream",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stream failure reporter", () => {
  it.each([
    ["agent_billing_rejected", "payment_not_confirmed", true],
    ["agent_billing_rejected", "PRIVATE_SENTINEL", false],
    ["unknown", "payment_not_confirmed", false],
  ])("preserves only the exact payment refusal for %s / %s", (errorCode, reason, expected) => {
    const event = failure({ errorCode, context: { reason, raw: "PRIVATE_SENTINEL" } });
    createSystemStreamFailureReporter("chat")(event);
    const [name, payload] = systemEvent.mock.calls[0];
    const row = buildStrictLogRow(name, {}, payload);
    if (expected) expect(row).toMatchObject({ errorCode, reason });
    else expect(row).not.toHaveProperty("reason");
    expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");

    createRequestStreamFailureReporter({} as never, "chat")(event);
    const [requestName, requestPayload] = requestEvent.mock.calls[0];
    expect(buildStrictLogRow(requestName, {}, requestPayload).reason).toBe(row.reason);
  });

  it("forwards bounded empty-step diagnostics onto route.operation.failed", () => {
    const event = failure({
      hop: "mcpjam_internal",
      context: {
        finishReason: "stop",
        outputTokens: 50,
        emptyStepCause: "output_tokens_positive",
        raw: "PRIVATE_SENTINEL",
      },
    });
    createRequestStreamFailureReporter({} as never, "chat")(event);
    const [name, payload] = requestEvent.mock.calls[0];
    expect(payload).toMatchObject({
      finishReason: "stop",
      outputTokens: 50,
      emptyStepCause: "output_tokens_positive",
    });
    const row = buildStrictLogRow(name, {}, payload);
    expect(row).toMatchObject({
      finishReason: "stop",
      outputTokens: 50,
      emptyStepCause: "output_tokens_positive",
    });
    expect(JSON.stringify(row)).not.toContain("PRIVATE_SENTINEL");

    const invalid = failure({
      context: {
        finishReason: "PRIVATE_SENTINEL",
        outputTokens: -1,
        emptyStepCause: "PRIVATE_SENTINEL",
      },
    });
    createSystemStreamFailureReporter("chat")(invalid);
    const [, invalidPayload] = systemEvent.mock.calls[0];
    expect(invalidPayload).not.toHaveProperty("finishReason");
    expect(invalidPayload).not.toHaveProperty("outputTokens");
    expect(invalidPayload).not.toHaveProperty("emptyStepCause");
  });
  it("classifies first, then emits the typed event with the EFFECTIVE origin", () => {
    const report = createRequestStreamFailureReporter({} as never, "chat")(
      failure(),
    );

    // Classification went through reportRouteFailure (capture ordering,
    // Sentry stamp, free-form row all live there).
    expect(reportRouteFailure).toHaveBeenCalledTimes(1);
    expect(report.origin).toBe("ambiguous");

    expect(requestEvent).toHaveBeenCalledTimes(1);
    const [name, payload] = requestEvent.mock.calls[0];
    expect(name).toBe("route.operation.failed");
    // origin comes from the capture decision's return, slug from its
    // normalized — never re-derived here.
    expect(payload).toMatchObject({
      transport: "http_stream",
      source: "mcp.chat-v2.engine-step",
      hop: "user_server_hop",
      origin: "ambiguous",
      slug: "transport/fetch_failed",
      errorMessage: "upstream reset",
    });
  });

  it("survives an error whose string coercion throws", () => {
    createRequestStreamFailureReporter({} as never, "chat")(
      failure({ error: Object.create(null) }),
    );
    expect(requestEvent).toHaveBeenCalledTimes(1);
    expect(requestEvent.mock.calls[0][1].errorMessage).toBe(
      "[unreadable error value]",
    );
  });

  it("caps the errorMessage at 500 chars", () => {
    createRequestStreamFailureReporter({} as never, "chat")(
      failure({ error: new Error("x".repeat(2000)) }),
    );
    expect(requestEvent.mock.calls[0][1].errorMessage).toHaveLength(500);
  });

  it("system variant emits through the system logger", () => {
    createSystemStreamFailureReporter("assistant-turn")(failure());
    expect(systemEvent).toHaveBeenCalledTimes(1);
    expect(requestEvent).not.toHaveBeenCalled();
  });

  it("oncePerTurn emits one typed event but still classifies every failure", () => {
    const wrapped = oncePerTurn(
      createRequestStreamFailureReporter({} as never, "chat"),
    );

    wrapped(failure({ source: "mcp.chat-v2.backend-stream" }));
    const second = wrapped(failure({ source: "mcp.chat-v2.agentic-loop" }));

    // A single turn must not count twice in the operation-failure rate…
    expect(requestEvent).toHaveBeenCalledTimes(1);
    // …but the second failure still gets its capture decision and free-form
    // row (Sentry dedupe is the stamp's job, not ours), and callers still
    // get a usable report back.
    expect(reportRouteFailure).toHaveBeenCalledTimes(2);
    expect(second.origin).toBe("ambiguous");
  });

  it("omits absent optional fields rather than fabricating them", () => {
    createRequestStreamFailureReporter({} as never, "chat")(failure());
    const payload = requestEvent.mock.calls[0][1];
    expect("errorCode" in payload).toBe(false);
    expect("rpcMethod" in payload).toBe(false);
  });
});

describe("stream failure reporter — capture outcome", () => {
  const ALWAYS = {
    always: true,
    tags: { surface: "mcpjam_agent", page_class: "incident" },
  };
  const capturedReport = {
    normalized: { slug: "internal/unknown" },
    origin: "ambiguous",
    captured: true,
  };

  it("forwards the event's capture policy into the classification", () => {
    createSystemStreamFailureReporter("chat")(failure({ capture: ALWAYS }));
    expect(reportRouteFailure).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ capture: ALWAYS }),
    );
  });

  it("records a capture on the request, so the request-log backstop skips it", () => {
    vi.mocked(reportRouteFailure).mockReturnValueOnce(capturedReport as never);
    const set = vi.fn();
    createRequestStreamFailureReporter({ set } as never, "chat")(
      failure({ capture: ALWAYS }),
    );
    expect(set).toHaveBeenCalledWith("failureCaptured", true);
  });

  it("records nothing for a failure that was not captured", () => {
    const set = vi.fn();
    createRequestStreamFailureReporter({ set } as never, "chat")(failure());
    expect(set).not.toHaveBeenCalled();
  });

  it("covers a SECOND failure in a turn: policy forwarded, outcome recorded", () => {
    // `oncePerTurn` classifies later failures directly rather than through
    // the reporter, so both the policy and the request's record of the
    // outcome must survive that shortcut.
    const set = vi.fn();
    const turn = oncePerTurn(
      createRequestStreamFailureReporter({ set } as never, "chat"),
    );
    turn(failure());
    vi.mocked(reportRouteFailure).mockReturnValueOnce(capturedReport as never);
    const second = turn(failure({ capture: ALWAYS }));

    expect(second.captured).toBe(true);
    expect(reportRouteFailure).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ capture: ALWAYS }),
    );
    expect(set).toHaveBeenCalledWith("failureCaptured", true);
    // Still one typed event per turn.
    expect(requestEvent).toHaveBeenCalledTimes(1);
  });
});
