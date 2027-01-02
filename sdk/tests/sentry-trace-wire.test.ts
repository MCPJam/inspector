import { checkProperty } from "@mcpjam/testing/property";
import { serializeEnvelope, type Envelope } from "@sentry/core";
import { expect, it, vi } from "vitest";
import {
  withSentryBoundary,
  type SentryDropCounter,
} from "../src/internal/telemetry.js";

const secret = "PRIVATE_SENTINEL";
const route = "/api/v1/projects/:projectId";
const headers = {
  event_id: "d".repeat(32),
  sent_at: new Date(0).toISOString(),
};
const root = "a".repeat(16);
const parent = "b".repeat(16);
const trace = "c".repeat(32);

async function wire(
  input: Envelope,
  disabled = false,
  onDrop?: SentryDropCounter
) {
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
    () => disabled,
    onDrop
  );
  await transport.send(input);
  expect(packets.join("")).not.toContain(secret);
  return packets.flatMap((packet) =>
    packet
      .split("\n")
      .slice(1)
      .filter((_, index) => index % 2 === 1)
      .map((line) => JSON.parse(line))
  );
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
    headers,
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

it("requires nonzero lowercase IDs on each strict trace family before serialization", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const family = draw.pick(["transaction", "span"]);
      const span_id = draw.pick([root, "0".repeat(16), secret, undefined]);
      const trace_id = draw.pick([trace, "0".repeat(32), secret, undefined]);
      const ids = {
        span_id: span_id ?? root,
        trace_id: trace_id ?? trace,
        parent_span_id: parent,
      };
      // Model a missing required field on an incoming Sentry payload.
      if (span_id === undefined) Reflect.deleteProperty(ids, "span_id");
      if (trace_id === undefined) Reflect.deleteProperty(ids, "trace_id");
      const drop = vi.fn();
      const result = await wire(
        family === "span"
          ? [{}, [[{ type: "span" }, ids]]]
          : [
              headers,
              [[{ type: "transaction" }, { contexts: { trace: ids } }]],
            ],
        false,
        drop
      );
      const valid = span_id === root && trace_id === trace;
      draw.saw(valid ? "kept" : "rejected");
      if (valid) {
        expect(result).toHaveLength(1);
        expect(
          family === "span" ? result[0] : result[0].contexts.trace
        ).toMatchObject(ids);
        expect(drop).not.toHaveBeenCalled();
      } else {
        expect(result).toEqual([]);
        expect(drop).toHaveBeenCalledWith("before_send", family, 1);
        expect(drop).toHaveBeenCalledWith("before_send", "span", 1);
        expect(drop).toHaveBeenCalledTimes(family === "span" ? 1 : 2);
      }
    },
    { everyCase: true, maxCases: 32, maxMs: 100 }
  );
  expect(saw).toEqual({ kept: 2, rejected: 30 });
});

it("preserves valid siblings and late parents after rejecting invalid trace records", async () => {
  const ids = { span_id: root, trace_id: trace };
  const fields = { data: {}, start_timestamp: 4 };
  const late = { ...fields, ...ids, span_id: parent, parent_span_id: root };
  const child = {
    ...fields,
    ...ids,
    span_id: "d".repeat(16),
    parent_span_id: parent,
  };
  const drop = vi.fn();
  const output = await wire(
    [
      headers,
      [
        [
          { type: "transaction" },
          {
            contexts: { trace: { ...ids, trace_id: "0".repeat(32) } },
            spans: [late],
          },
        ],
        [
          { type: "transaction" },
          {
            contexts: { trace: ids },
            start_timestamp: 4,
            timestamp: 7,
            spans: [
              { ...late, span_id: secret },
              child,
              { ...late, trace_id: "e".repeat(32) },
              { ...fields, ...ids },
              late,
              child,
            ],
          },
        ],
      ],
    ],
    false,
    drop
  );
  const standalone = await wire(
    [
      {},
      [
        [{ type: "span" }, { ...ids, span_id: "A".repeat(16) }],
        [{ type: "span" }, late],
      ],
    ],
    false,
    drop
  );
  expect(output).toHaveLength(1);
  expect(output[0]).toMatchObject({
    contexts: { trace: ids },
    start_timestamp: 4,
    timestamp: 7,
    spans: [child, late],
  });
  expect(standalone).toMatchObject([late]);
  expect(drop.mock.calls).toEqual([
    ["before_send", "span", 6],
    ["before_send", "transaction", 1],
    ["before_send", "span", 1],
  ]);
});

it("counts the root and children even when an earlier event took the slot", async () => {
  const drop = vi.fn();
  const ids = { span_id: root, trace_id: trace };
  const output = await wire(
    [
      headers,
      [
        [{ type: "transaction" }, { contexts: { trace: ids } }],
        [
          { type: "transaction" },
          {
            contexts: { trace: { ...ids, span_id: secret } },
            spans: [{ ...ids, data: {}, start_timestamp: 4 }],
          },
        ],
      ],
    ],
    false,
    drop
  );
  expect(output).toHaveLength(1);
  expect(drop).toHaveBeenCalledWith("before_send", "transaction", 1);
  expect(drop).toHaveBeenCalledWith("before_send", "span", 2);
});

it("counts invalid standalone spans before the Node transport sends the retained records", async () => {
  const { NodeClient, createTransport, defaultStackParser } =
    await import("@sentry/node");
  const requests: string[] = [];
  const drops = vi.fn();
  const client = new NodeClient({
    dsn: "https://public@example.invalid/1",
    stackParser: defaultStackParser,
    integrations: [],
    sendClientReports: true,
    transport: (options) =>
      withSentryBoundary(
        createTransport(options, async ({ body }) => {
          requests.push(
            typeof body === "string" ? body : new TextDecoder().decode(body)
          );
          return { statusCode: 200 };
        }),
        () => ({}),
        () => false,
        (reason, category, count) => {
          drops(reason, category, count);
          options.recordDroppedEvent(reason, category, count);
        }
      ),
  });
  client.init();
  try {
    const transport = client.getTransport();
    if (!transport) throw new Error("Expected an in-memory transport");
    await transport.send([
      {},
      [
        [
          { type: "span" },
          { trace_id: trace, span_id: "0".repeat(16), description: secret },
        ],
      ],
    ]);
    expect(requests).toEqual([]);
    await transport.send([
      {},
      [
        [
          { type: "span" },
          { trace_id: trace, span_id: root, parent_span_id: parent },
        ],
      ],
    ]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0].split("\n")[2])).toMatchObject({
      trace_id: trace,
      span_id: root,
      parent_span_id: parent,
    });
    expect(drops.mock.calls).toEqual([["before_send", "span", 1]]);
  } finally {
    await client.close(1000);
  }
  expect(requests.join("")).not.toContain(secret);
});
