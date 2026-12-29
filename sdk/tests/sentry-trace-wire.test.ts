import { checkProperty } from "@mcpjam/testing/property";
import { serializeEnvelope, type Envelope } from "@sentry/core";
import { expect, it } from "vitest";
import { withSentryBoundary } from "../src/internal/telemetry.js";

const secret = "PRIVATE_SENTINEL";
const route = "/api/v1/projects/:projectId";
const root = "a".repeat(16);
const parent = "b".repeat(16);
const trace = "c".repeat(32);

async function wire(input: Envelope, disabled = false) {
  const packets: string[] = [];
  const transport = withSentryBoundary(
    {
      async send(envelope: Envelope) {
        const body = serializeEnvelope(envelope);
        packets.push(
          typeof body === "string" ? body : new TextDecoder().decode(body)
        );
        return {};
      },
      async flush() {
        return true;
      },
    },
    () => ({ routes: [route], inspectorServer: true, actorId: "d".repeat(16) }),
    () => disabled
  );
  await transport.send(input);
  expect(packets.join("")).not.toContain(secret);
  return packets.map((packet) => JSON.parse(packet.split("\n")[2]));
}

it("keeps the transaction parent and every supplied child through Sentry serialization", async () => {
  const spans = Array.from({ length: 137 }, (_, i) => ({
    trace_id: trace,
    span_id: (i + 1).toString(16).padStart(16, "0"),
    parent_span_id: root,
    op: "http.client",
    description: secret,
    data: {
      "http.request.method": "GET",
      "http.response.status_code": 200,
      url: secret,
    },
    start_timestamp: 1,
    timestamp: 2,
  }));
  const input: Envelope = [
    {},
    [
      [
        { type: "transaction" },
        {
          transaction: "GET " + route,
          contexts: {
            trace: {
              trace_id: trace,
              span_id: root,
              parent_span_id: parent,
              op: "http.server",
              status: "ok",
              data: { url: secret },
            },
          },
          spans,
          start_timestamp: 1,
          timestamp: 3,
        },
      ],
    ],
  ];
  expect(await wire(input, true)).toEqual([]);
  const [event] = await wire(input);
  expect(event.user).toBeUndefined();
  expect(event.spans).toHaveLength(137);
  expect(event.transaction).toBe("GET " + route);
  expect(event.contexts.trace).toMatchObject({
    parent_span_id: parent,
    trace_id: trace,
    span_id: root,
    status: "ok",
  });
  expect(event.spans.at(-1)).toMatchObject({
    span_id: spans[136].span_id,
    parent_span_id: root,
    description: "unknown_operation",
    data: { "http.request.method": "GET", "http.response.status_code": 200 },
  });
});

it("keeps only finite trace fields and exact route templates on standalone spans", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const named = draw.pick([true, false]);
      const status = draw.pick([503, 99, 600, 200.5, secret]);
      const method = draw.pick(["POST", secret]);
      const link = draw.pick([parent, "0".repeat(16), secret]);
      const op = draw.pick(["pageload", "resource.script", secret]);
      const [span] = await wire([
        {},
        [
          [
            { type: "span" },
            {
              description: named ? route : route + "?" + secret,
              op,
              span_id: root,
              trace_id: trace,
              parent_span_id: link,
              data: {
                "http.request.method": method,
                "http.response.status_code": status,
                "http.url": secret,
                other: secret,
              },
              status: named ? "deadline_exceeded" : secret,
              start_timestamp: 2,
              timestamp: 3,
            },
          ],
        ],
      ]);
      draw.saw(named ? "known" : "unknown");
      expect(span.description).toEqual(named ? route : "unknown_operation");
      expect(span.op).toEqual(op === secret ? "function" : op);
      expect(span.status).toEqual(named ? "deadline_exceeded" : undefined);
      expect(span.parent_span_id).toEqual(link === parent ? parent : undefined);
      expect(span.data).toEqual({
        ...(method === "POST" ? { "http.request.method": method } : {}),
        ...(status === 503 ? { "http.response.status_code": status } : {}),
      });
    },
    { everyCase: true, maxCases: 180, maxMs: 150 }
  );
  expect(saw).toEqual({ known: 90, unknown: 90 });
});

it("uses a trusted route template but drops raw URLs and self-references", async () => {
  const [span] = await wire([
    {},
    [
      [
        { type: "span" },
        {
          trace_id: trace,
          span_id: root,
          parent_span_id: root,
          description: "GET /api/v1/projects/" + secret,
          op: "http.server",
          data: { "http.route": route, "url.full": secret },
        },
      ],
    ],
  ]);
  expect(span.description).toBe(route);
  expect(span.parent_span_id).toBeUndefined();
  expect(span.data).toEqual({ "http.route": route });
});
