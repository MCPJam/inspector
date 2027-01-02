import { describe, expect, it } from "vitest";
import {
  rebuildSentryBreadcrumb,
  restrictSentryEnvelope,
  rebuildSentryEvent,
  rebuildSentrySpan,
  rebuildSentryTransaction,
} from "../src/internal/telemetry.js";

const secret = "PRIVATE_SENTINEL_customer_content";
const catalog = {
  files: ["server/example.ts"],
  routes: ["/api/items/:id"],
  actorId: "ab5fb35f-4604-4d5b-8724-fd2e69539cbe",
};
const dirty = {
  event_id: "a".repeat(32),
  user: { id: secret, email: secret },
  message: secret,
  request: { url: secret, data: secret },
  contexts: { arbitrary: secret },
  extra: { content: secret },
  tags: { deployment: "hosted", arbitrary: secret },
  attachments: [secret],
  exception: {
    values: [
      {
        type: "TypeError",
        value: secret,
        stacktrace: {
          frames: [
            {
              filename: "server/example.ts",
              function: "handle",
              lineno: 10,
              vars: { secret },
              pre_context: [secret],
            },
            {
              filename: `/home/${secret}/server/example.ts`,
              function: "handle",
              in_app: true,
            },
            { filename: "server/example.ts", function: secret },
          ],
        },
      },
      { type: secret, value: secret },
    ],
  },
  breadcrumbs: [
    { category: "http", type: "http", message: secret, data: { secret } },
  ],
};

describe("strict telemetry reconstruction", () => {
  it("accepts only exact trusted frame aliases and drops non-diagnostic envelope families", () => {
    const event = {
      exception: {
        values: [
          {
            type: "Error",
            stacktrace: {
              frames: [
                { filename: "/trusted/server/example.ts", function: secret, lineno: 7 },
              ],
            },
          },
        ],
      },
    };
    const options = {
      ...catalog,
      frameAliases: { "/trusted/server/example.ts": "server/example.ts" },
    };
    const result = rebuildSentryEvent(event, options);
    expect(JSON.stringify(result)).toContain('"filename":"server/example.ts"');
    expect(JSON.stringify(result)).not.toContain("/trusted/");
    const envelope: [object, unknown[]] = [
      { trace: { secret } },
      [
        [{ type: "event" }, dirty],
        [{ type: "transaction" }, { transaction: secret }],
        ...[
          "attachment",
          "replay_event",
          "replay_recording",
          "profile",
          "session",
          "log",
        ].map((type) => [{ type }, secret]),
      ],
    ];
    restrictSentryEnvelope(envelope, options);
    expect(envelope[0]).toMatchObject({ event_id: "a".repeat(32), sent_at: expect.any(String) });
    expect(envelope[1]).toHaveLength(1);
    expect(JSON.stringify(envelope)).not.toContain(secret);
  });
  it("rebuilds exception chains without mutating the source or retaining unknown fields", () => {
    const output = rebuildSentryEvent(dirty, catalog);
    expect(JSON.stringify(output)).not.toContain(secret);
    expect(dirty.message).toBe(secret);
    expect(output).toMatchObject({
      user: { id: catalog.actorId },
      tags: { deployment: "hosted" },
      extra: { dropped_frames: 2 },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "TypeError",
            stacktrace: {
              frames: [
                {
                  filename: "server/example.ts",
                  lineno: 10,
                  in_app: true,
                },
              ],
            },
          },
          { type: "UnknownError", value: "UnknownError" },
        ],
      },
      breadcrumbs: [{ category: "http", type: "http" }],
    });
    expect(rebuildSentryEvent(dirty)).not.toHaveProperty("user");
    expect(
      rebuildSentryEvent(dirty, { ...catalog, release: "1.2.3", dist: "npm" })
    ).toMatchObject({
      release: "1.2.3",
      dist: "npm",
      fingerprint: ["{{ default }}", "UnknownError"],
    });

  });
  it("groups XAA exceptions only by an allowlisted refusal reason", () => {
    const capture = (reason: string) =>
      rebuildSentryEvent({
        ...dirty,
        fingerprint: [secret],
        tags: { xaa_failure: reason },
      }).fingerprint;

    expect(capture("authorization_rejected")).toEqual([
      "xaa.connect.mint",
      "authorization_rejected",
    ]);
    expect(capture(secret)).toEqual(["{{ default }}", "UnknownError"]);
  });

  it("groups a frameless exception by the cataloged event that captured it", () => {
    const options = {
      ...catalog,
      errors: ["McpError"],
      diagnosticFields: { event: ["process.unhandled_rejection"] },
    };
    const capture = (event: string) =>
      rebuildSentryEvent(
        {
          exception: {
            values: [
              {
                type: secret,
                stacktrace: { frames: [{ filename: secret, lineno: 3 }] },
              },
            ],
          },
          extra: { event },
        },
        options
      );
    expect(capture("process.unhandled_rejection")).toMatchObject({
      exception: { values: [{ type: "UnknownError", value: "UnknownError" }] },
      fingerprint: [
        "{{ default }}",
        "UnknownError",
        "process.unhandled_rejection",
      ],
      extra: { event: "process.unhandled_rejection", dropped_frames: 1 },
    });
    expect(capture(secret).fingerprint).toEqual([
      "{{ default }}",
      "UnknownError",
    ]);
    expect(JSON.stringify(capture(secret))).not.toContain(secret);
    expect(
      rebuildSentryEvent(
        { exception: { values: [{ type: "McpError" }] } },
        options
      ).fingerprint
    ).toEqual(["{{ default }}", "McpError"]);
  });
  it("leaves the fingerprint of an exception with an owned frame alone", () => {
    const output = rebuildSentryEvent(
      {
        exception: {
          values: [
            {
              type: "TypeError",
              stacktrace: {
                frames: [{ filename: "server/example.ts", lineno: 10 }],
              },
            },
          ],
        },
        extra: { event: "process.unhandled_rejection" },
      },
      {
        ...catalog,
        diagnosticFields: { event: ["process.unhandled_rejection"] },
      }
    );
    expect(output.fingerprint).toEqual(["{{ default }}", "TypeError"]);
    expect(output.extra).toMatchObject({
      event: "process.unhandled_rejection",
    });
  });
  it("rebuilds transactions and child spans separately", () => {
    const span = {
      description: secret,
      data: { secret },
      tags: { secret },
      op: "http.client",
      trace_id: "a".repeat(32),
      span_id: "b".repeat(16),
      start_timestamp: 3,
      timestamp: 4,
    };
    const output = rebuildSentryTransaction(
      {
        ...dirty,
        type: "transaction",
        transaction: secret,
        contexts: { trace: { trace_id: span.trace_id, span_id: "c".repeat(16) } },
        start_timestamp: 3,
        timestamp: 4,
        spans: [span],
      },
      catalog
    );
    expect(JSON.stringify(output)).not.toContain(secret);
    expect(output?.transaction).toBe("unknown_operation");
    expect(
      rebuildSentrySpan({ ...span, description: "/api/items/:id" }, catalog)
    ).toMatchObject({ description: "/api/items/:id", data: {} });
    expect(rebuildSentryBreadcrumb({ message: secret })).toBeNull();
  });
});

describe("XAA mint refusal tags", () => {
  // The inspector tags a mint the customer's authorization server refused so
  // triage can read the AS's verdict without the scrubbed message. The kind is
  // a finite vocabulary; the status and the RFC 6749 code are open but bounded.
  it("keeps the kind, the AS status and the RFC 6749 error code", () => {
    const event = rebuildSentryEvent({
      level: "warning",
      tags: {
        page_class: "routine",
        xaa_failure: "authorization_rejected",
        xaa_as_status: "400",
        xaa_as_error: "invalid_grant",
      },
    });

    expect(event.tags).toEqual({
      page_class: "routine",
      xaa_failure: "authorization_rejected",
      xaa_as_status: "400",
      xaa_as_error: "invalid_grant",
    });
  });

  it("drops an unknown kind, a non-HTTP status and a code outside the RFC charset or length", () => {
    const event = rebuildSentryEvent({
      tags: {
        xaa_failure: "signing_failed",
        xaa_as_status: "abc",
        xaa_as_error: 'bad "code"',
      },
    });
    expect(event.tags).toEqual({});

    expect(rebuildSentryEvent({ tags: { xaa_as_status: "999" } }).tags).toEqual({});
    expect(rebuildSentryEvent({ tags: { xaa_as_status: "40" } }).tags).toEqual({});
    expect(
      rebuildSentryEvent({ tags: { xaa_as_error: "x".repeat(65) } }).tags
    ).toEqual({});
    expect(rebuildSentryEvent({ tags: { xaa_as_error: "" } }).tags).toEqual({});
    expect(
      rebuildSentryEvent({ tags: { xaa_failure: "authorization_server_unknown" } })
        .tags
    ).toEqual({ xaa_failure: "authorization_server_unknown" });
  });
});

describe("Convex query function tag", () => {
  // The client tags a failed Convex query with the function it called, parsed
  // from the client's own `[CONVEX Q(module:function)]` prefix. Under the
  // strict boundary every such failure is a bare `Error` with the same stack,
  // so the function name is the only thing that tells two of them apart.
  const queryFailure = (convexFunction: unknown) =>
    rebuildSentryEvent({
      exception: { values: [{ type: "Error" }] },
      tags: { convex_function: convexFunction },
    });

  it("keeps the function name and groups each function separately", () => {
    const event = queryFailure("legalAcceptance:getStatus");

    expect(event.tags).toEqual({
      convex_function: "legalAcceptance:getStatus",
    });
    expect(event.fingerprint).toEqual([
      "{{ default }}",
      "Error",
      "legalAcceptance:getStatus",
    ]);
    expect(queryFailure("projects/members:list").fingerprint).toEqual([
      "{{ default }}",
      "Error",
      "projects/members:list",
    ]);
  });

  it("drops a value that is not a module:function path", () => {
    for (const value of [
      "user@example.com",
      "getStatus",
      "legalAcceptance:get Status",
      `legalAcceptance:${"x".repeat(129)}`,
      42,
    ]) {
      const event = queryFailure(value);
      expect(event.tags).toEqual({});
      expect(event.fingerprint).toEqual(["{{ default }}", "Error"]);
    }
  });
});
