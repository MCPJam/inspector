import type { Envelope } from "@sentry/core";
import { afterEach, expect, it, vi } from "vitest";
const policy = vi.hoisted(() => ({ strict: true, names: true, actor: "user_01K00000000000000000000000" }));
vi.mock("../telemetry-context", () => ({
  currentTelemetryActor: () => policy.actor,
  telemetryNamesAllowed: () => policy.names,
  currentTelemetryCaptureContext: () => ({ policy: { content: policy.strict ? "strict" : "full" } }),
}));
import { browserSentryOptions, blockSentryReplay, withStrictSentryTransport } from "../strict-sentry-boundary";
import { stampSentryEvent, stampSentrySpanJson, stampSentrySpanStart, stampSentryBreadcrumb } from "../sentry-capture-policy";

let sequence = 0;
const eventId = () => (++sequence).toString(16).padStart(32, "0");
const traceId = "c".repeat(32);
const spanId = () => (++sequence).toString(16).padStart(16, "0");
function sender() {
  const send = vi.fn(async (_envelope: Envelope) => ({}));
  const full = vi.fn((_type: string, payload: Record<string, unknown>) => payload);
  const transport = withStrictSentryTransport({ send, flush: vi.fn(async () => true) }, full, "hosted");
  const deliver = (type: string, payload: object) => transport.send([{}, [[{ type }, payload]]] as never);
  return { send, full, deliver, transport };
}
afterEach(() => { policy.strict = true; policy.names = true; policy.actor = "user_01K00000000000000000000000"; vi.unstubAllGlobals(); });
afterEach(() => vi.unstubAllEnvs());

it("rebuilds unknown errors, transactions and spans and denies other envelope families", async () => {
  const { transport, send } = sender();
  const unsafe = { message: "SENTINEL", extra: { prompt: "SENTINEL" }, user: { email: "SENTINEL" } };
  const items = [
    [{ type: "event", filename: "SENTINEL" }, { ...unsafe, exception: { values: [{ type: "TypeError", value: "SENTINEL" }] } }],
    [{ type: "transaction" }, { ...unsafe, spans: [{ ...unsafe, trace_id: traceId, span_id: spanId() }] }],
    [{ type: "span" }, { ...unsafe, trace_id: traceId, span_id: spanId() }],
    ...["replay_event", "replay_recording", "attachment", "profile", "session", "log", "unknown"].map((type) => [{ type }, unsafe]),
  ];
  await transport.send([{ trace: "SENTINEL" }, items] as never);
  const output = send.mock.calls[0][0];
  expect(output[0]).toMatchObject({ event_id: expect.stringMatching(/^[a-f0-9]{32}$/), sent_at: expect.any(String) });
  expect(output[1].map(([header]) => header.type)).toEqual(["event", "span"]);
  expect(JSON.stringify(output)).not.toContain("SENTINEL");
});

it("stamps without changing payload, keeps resolved full positives, and tightens queued events", async () => {
  const { deliver, send } = sender();
  policy.strict = false;
  const event = { event_id: eventId(), message: "FULL_POSITIVE" };
  stampSentryEvent(event);
  expect(event.message).toBe("FULL_POSITIVE");
  await deliver("event", structuredClone(event));
  expect(JSON.stringify(send.mock.calls[0])).toContain("FULL_POSITIVE");
  policy.strict = true;
  await deliver("event", structuredClone(event));
  expect(JSON.stringify(send.mock.calls[1])).not.toContain("FULL_POSITIVE");
  const strictEvent = { event_id: eventId(), message: "SENTINEL" };
  stampSentryEvent(strictEvent);
  policy.strict = false;
  await deliver("event", strictEvent);
  expect(JSON.stringify(send.mock.calls[2])).not.toContain("SENTINEL");
});

it("never relaxes standalone spans or strict children inside full transactions", async () => {
  const { deliver, send } = sender();
  policy.strict = false;
  const root = spanId();
  stampSentrySpanStart({ spanContext: () => ({ spanId: root }) });
  policy.strict = true;
  const child = { trace_id: traceId, span_id: spanId(), description: "SENTINEL", data: { content: "SENTINEL" } };
  stampSentrySpanStart({ spanContext: () => ({ spanId: child.span_id }) });
  policy.strict = false;
  expect(stampSentrySpanJson(child)).toBe(child);
  await deliver("span", child);
  const transaction = { type: "transaction", event_id: eventId(), contexts: { trace: { trace_id: traceId, span_id: root } }, spans: [child] };
  stampSentryEvent(transaction);
  await deliver("transaction", transaction);
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
  const full = { trace_id: traceId, span_id: spanId(), data: { content: "FULL_POSITIVE" } };
  stampSentrySpanStart({ spanContext: () => ({ spanId: full.span_id }) });
  stampSentrySpanJson(full);
  await deliver("span", full);
  expect(JSON.stringify(send.mock.calls[2])).toContain("FULL_POSITIVE");
});

it("tightens copied strict breadcrumbs and actor changes at send", async () => {
  const { deliver, send, full } = sender();
  const crumb = { timestamp: ++sequence, message: "SENTINEL" };
  stampSentryBreadcrumb(crumb);
  policy.strict = false;
  const event = { event_id: eventId(), breadcrumbs: [{ ...crumb }] };
  stampSentryEvent(event);
  await deliver("event", event);
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
  const named = { event_id: eventId(), user: { email: "SENTINEL" } };
  stampSentryEvent(named);
  policy.actor = "user_01K00000000000000000000001";
  await deliver("event", named);
  expect(full).not.toHaveBeenCalled();
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
});

it("uses the replay SDK's hint ID and denies recording after replay revocation", async () => {
  const { transport, send } = sender();
  policy.strict = false;
  const id = eventId();
  // Installed Replay emits preprocessEvent before event_id is copied from this hint.
  stampSentryEvent({ type: "replay_event" }, { event_id: id });
  const envelope = () => [{}, [[{ type: "replay_event" }, { event_id: id }], [{ type: "replay_recording" }, '{"segment_id":0}\n[{"type":3,"data":{},"timestamp":1}]']]];
  await transport.send(envelope() as never);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0][1]).toHaveLength(2);
  blockSentryReplay(id);
  await transport.send(envelope() as never);
  expect(send).toHaveBeenCalledOnce();
});

it("accepts exact emitted asset URLs but rejects customer origins sharing their basename", () => {
  vi.stubGlobal("__MCPJAM_TELEMETRY_FILES__", ["assets/app-abc.js"]);
  const options = browserSentryOptions();
  expect(options.frameAliases?.[`${window.location.origin}/assets/app-abc.js`]).toBe("assets/app-abc.js");
  expect(options.frameAliases?.["https://customer.example/assets/app-abc.js"]).toBeUndefined();
  expect(options.files).toContain("assets/app-abc.js");
});

it.each([
  ["preview", true, "preview"],
  ["staging", true, "staging"],
  ["production", true, "prod"],
  [undefined, true, "prod"],
  [undefined, false, "dev"],
  ["qa", false, "dev"],
] as const)(
  "reports VITE_ENVIRONMENT=%s with PROD=%s as %s",
  (label, prod, environment) => {
    // Undefined clears an ambient value, e.g. from a developer's .env.local.
    vi.stubEnv("VITE_ENVIRONMENT", label);
    vi.stubEnv("PROD", prod);
    expect(browserSentryOptions().environment).toBe(environment);
  },
);

it("sends a rebuilt event under the build's deployment, not the event's own environment", async () => {
  vi.stubEnv("VITE_ENVIRONMENT", "staging");
  vi.stubEnv("PROD", true);
  const { deliver, send } = sender();
  await deliver("event", {
    event_id: eventId(),
    environment: "production",
    message: "x",
  });
  expect(send.mock.calls[0][0][1][0][1]).toMatchObject({
    environment: "staging",
  });
});

it("does not miss a strict child beyond the first hundred full spans", async () => {
  const { deliver, send } = sender();
  policy.strict = false;
  const root = spanId();
  stampSentrySpanStart({ spanContext: () => ({ spanId: root }) });
  const spans = Array.from({ length: 101 }, () => {
    const span = { trace_id: traceId, span_id: spanId(), description: "full" };
    stampSentrySpanStart({ spanContext: () => ({ spanId: span.span_id }) });
    return stampSentrySpanJson(span);
  });
  policy.strict = true;
  const child = { trace_id: traceId, span_id: spanId(), description: "SENTINEL" };
  stampSentrySpanStart({ spanContext: () => ({ spanId: child.span_id }) });
  policy.strict = false;
  spans.push(stampSentrySpanJson(child));
  const event = { type: "transaction", event_id: eventId(), contexts: { trace: { trace_id: traceId, span_id: root } }, spans };
  stampSentryEvent(event);
  await deliver("transaction", event);
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
  expect(JSON.stringify(send.mock.calls)).toContain("unknown_operation");
});

it("reports denied recordings and reconstructs client counters and full-event headers", async () => {
  policy.strict = false;
  const send = vi.fn(async (_value: Envelope) => ({}));
  const drop = vi.fn();
  const transport = withStrictSentryTransport({ send, flush: async () => true }, (_type, payload) => payload, "hosted", () => false, drop);
  const event = { event_id: eventId(), message: "full" };
  stampSentryEvent(event);
  await transport.send([{ trace: "SENTINEL" }, [
    [{ type: "event" }, event],
    [{ type: "replay_recording" }, "invalid"],
    [{ type: "client_report" }, { timestamp: 1, discarded_events: [{ reason: "before_send", category: "replay", quantity: 1, secret: "SENTINEL" }] }],
  ]] as never);
  expect(drop).toHaveBeenCalledWith("before_send", "replay", 1);
  expect(send.mock.calls[0][0][0]).toEqual({ event_id: event.event_id, sent_at: expect.any(String) });
  expect(send.mock.calls[0][0][1]).toHaveLength(2);
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
});

it("titles and groups a guest-session or stalled-load report by its listed code", async () => {
  const { deliver, send } = sender();
  const report = (type: string, code: string) =>
    deliver("event", {
      event_id: eventId(),
      exception: { values: [{ type, value: "SENTINEL" }] },
      extra: { code, attempts: 4 },
    });
  await report("GuestSessionRequestError", "guest_session/network/SELF_SIGNED_CERT_IN_CHAIN");
  await report("AppLoadStalledError", "app_load/guest_session_failed");
  await report("GuestSessionRequestError", "guest_session/host_not_allowed");
  await report("GuestSessionRequestError", "guest_session/origin_not_allowed");
  await report("GuestSessionRequestError", "guest_session/revoked");
  await report("GuestSessionRequestError", "guest_session/http_401");
  await report("GuestSessionRequestError", "guest_session/http_403");
  await report("GuestSessionRequestError", "guest_session/SENTINEL");
  const [tls, stall, hostDenied, originDenied, revoked, http401, http403, unlisted] =
    send.mock.calls.map((call) => call[0][1][0][1] as {
      exception: { values: { type: string; value: string }[] };
      fingerprint: string[];
    });
  expect(tls.exception.values[0]).toMatchObject({
    type: "GuestSessionRequestError",
    value: "guest_session/network/SELF_SIGNED_CERT_IN_CHAIN",
  });
  expect(tls.fingerprint).toContain("guest_session/network/SELF_SIGNED_CERT_IN_CHAIN");
  expect(stall.exception.values[0]).toMatchObject({
    type: "AppLoadStalledError",
    value: "app_load/guest_session_failed",
  });
  for (const [payload, code] of [
    [hostDenied, "guest_session/host_not_allowed"],
    [originDenied, "guest_session/origin_not_allowed"],
    [revoked, "guest_session/revoked"],
    [http401, "guest_session/http_401"],
    [http403, "guest_session/http_403"],
  ] as const) {
    expect(payload.exception.values[0]).toMatchObject({
      type: "GuestSessionRequestError",
      value: code,
    });
    expect(payload.fingerprint).toContain(code);
  }
  // An unlisted code never leaves, so it cannot split or name an issue.
  expect(unlisted.fingerprint).not.toContain("guest_session/SENTINEL");
  expect(JSON.stringify(send.mock.calls)).not.toContain("SENTINEL");
});

it("skips invalid strict trace records without consuming the event slot", async () => {
  const send = vi.fn(async (_envelope: [object, unknown[]]) => ({}));
  const drop = vi.fn();
  const transport = withStrictSentryTransport(
    { send, flush: async () => true },
    () => null,
    "hosted",
    () => false,
    drop,
  );
  const root = { trace_id: traceId, span_id: spanId() };
  const child = { trace_id: traceId, span_id: spanId(), parent_span_id: root.span_id };
  const invalid = { trace_id: "0".repeat(32), span_id: spanId(), description: "SENTINEL" };
  await transport.send([{}, [
    [{ type: "transaction" }, { contexts: { trace: invalid } }],
    [{ type: "span" }, invalid],
    [{ type: "transaction" }, { contexts: { trace: root }, spans: [invalid, child] }],
    [{ type: "span" }, child],
    [{ type: "transaction" }, { contexts: { trace: invalid }, spans: [child] }],
    [{ type: "transaction" }, null],
  ]]);
  expect(send).toHaveBeenCalledOnce();
  const output = send.mock.calls[0][0];
  expect(output[1]).toMatchObject([
    [{ type: "transaction" }, { contexts: { trace: root }, spans: [child] }],
    [{ type: "span" }, child],
  ]);
  expect(JSON.stringify(output)).not.toContain("SENTINEL");
  expect(drop).toHaveBeenCalledWith("before_send", "transaction", 1);
  expect(drop).toHaveBeenCalledWith("before_send", "span", 5);
  expect(drop).toHaveBeenCalledTimes(5);
});
