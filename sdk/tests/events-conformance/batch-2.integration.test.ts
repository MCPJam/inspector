/**
 * Batch 2, "subscribe request": every row of the rubric for events-6 to
 * events-10, run the way the CLI runs it against the row's switch URL.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { missingInputMessage } from "../../src/conformance-input.js";
import { createEventsConformanceReport } from "../../src/conformance-report-events.js";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import { startEventsConformanceReceiver } from "../../src/events-conformance/receiver.js";
import {
  EVENTS_RULE_CHECKS,
  type EventsRuleCheckId,
} from "../../src/events-conformance/rule-checks.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import { events10 } from "../../src/events-conformance/rules/events-10.js";
import type { RuleContext } from "../../src/events-conformance/rules/types.js";
import type { EventsConformanceConfig } from "../../src/events-conformance/runner.js";
import type { EventsConformanceModeTarget } from "../../src/events-conformance/types.js";
import { FIXTURE_PRIVATE_WORKSPACE } from "../support/dual-era-events.js";
import {
  rubricStatus,
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: "Pass" | "Fail" | "Skip" | "Warning",
  message: RegExp,
];

const TRUSTED = "?eventsCaller=trusted";
const broken = (how: string) => `${TRUSTED}&eventsSubscribe=${how}`;

const ROWS: Row[] = [
  ["events-6", "P1", TRUSTED, "Pass", /every bad secret was refused/],
  [
    "events-6",
    "F1",
    broken("any-secret"),
    "Fail",
    /no whsec_ prefix was accepted/,
  ],
  [
    "events-6",
    "F2",
    broken("any-length-secret"),
    "Fail",
    /^a 23-byte secret was accepted; a 65-byte secret was accepted$/,
  ],
  [
    "events-6",
    "F3",
    broken("secret-32600"),
    "Fail",
    /^(?:a[^;]+-32600 instead of -32602(?:; |$)){4}$/,
  ],
  ["events-7", "P1", TRUSTED, "Pass", /is a date/],
  ["events-7", "F1", broken("null-grant"), "Fail", /^ttlMs 60000: .*null/],
  ["events-7", "F2", broken("null-default"), "Fail", /^no ttlMs: .*null/],
  ["events-8", "P1", "", "Pass", /refused with -32024$/],
  ["events-8", "F1", TRUSTED, "Fail", /^events\/subscribe .* was accepted/],
  [
    "events-8",
    "F2",
    "?eventsSubscribe=forbidden-32600",
    "Fail",
    /^events\/subscribe .*-32600.*; events\/unsubscribe .*-32600/,
  ],
  [
    "events-8",
    "F3",
    "?eventsSubscribe=open-unsubscribe",
    "Fail",
    /^events\/unsubscribe with no login was refused with -32023 instead/,
  ],
  ["events-9", "P1", TRUSTED, "Pass", /refused with -32602/],
  ["events-9", "F1", broken("http-url"), "Fail", /was accepted/],
  ["events-9", "F2", broken("http-url-32027"), "Fail", /-32027 instead of/],
  ["events-10", "P1", TRUSTED, "Pass", /refused with -32024: Forbidden$/],
  [
    "events-10",
    "F1",
    broken("no-permission-check"),
    "Fail",
    /off limits for this caller/,
  ],
  ["events-10", "S2", TRUSTED, "Skip", /nobody told the check/],
  ...([6, 7, 8, 9, 10] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

/** "MCPJam: pick the off-limits event and arguments". Row S2 picks nothing. */
const OFF_LIMITS = {
  "events-10": {
    eventName: "fixture.changed",
    arguments: { workspace: FIXTURE_PRIVATE_WORKSPACE },
  },
};

describe.concurrent("batch 2 of the Events rule checks", () => {
  it.each(ROWS)(
    "%s %s: %s is a %s",
    async (id, row, query, expected, message) => {
      const result = await runRulesOnFixture({
        query,
        config: {
          checkIds: [id],
          ...(row === "S2" ? {} : { checkInputs: OFF_LIMITS }),
        },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(rubricStatus(check!)).toBe(expected);
      expect(result.cleanupErrors).toBeUndefined();
    },
    30_000
  );

  it.each([
    ["Skip", "the run has no login", {}, "login"],
    [
      "Skip",
      "the run has no webhook receiver",
      { query: TRUSTED, withoutReceiver: true },
      "eventsWebhookReceiver",
    ],
    [
      "Warning",
      "the server refuses the login the run has",
      { accessToken: "a-token" },
      undefined,
    ],
  ])(
    "is a %s when no valid subscription works to compare with: %s",
    async (expected, _why, options, missingInput) => {
      const { checks } = await runRulesOnFixture({
        ...options,
        config: {
          checkIds: ["events-6", "events-7", "events-9", "events-10"],
          checkInputs: OFF_LIMITS,
        },
      });
      expect(checks).toHaveLength(4);
      for (const check of checks) {
        expect(rubricStatus(check)).toBe(expected);
        expect(check.details?.missingInput).toBe(missingInput);
      }
    }
  );

  it("events-10: the order of nested argument names makes no other request", async () => {
    const event = (filter: Record<string, unknown>) => ({
      name: "order",
      arguments: { filter },
    });
    const ctx: Partial<RuleContext> = {
      target: event({ city: "Rome", open: true }),
      offLimits: event({ open: true, city: "Rome" }),
    };
    await expect(events10.observe(ctx as RuleContext)).rejects.toThrow(
      "same as the normal one"
    );
  });

  it("events-10: is a Warning when the off-limits request is the normal one", async () => {
    const result = await runRulesOnFixture({
      query: TRUSTED,
      config: {
        checkIds: ["events-10"],
        checkInputs: { "events-10": { eventName: "fixture.changed" } },
      },
    });
    expect(result.checks[0]!.message).toMatch(/same as the normal one/);
    expect(rubricStatus(result.checks[0]!)).toBe("Warning");
  });
});

describe.concurrent("events-10 and what a run names as off limits", () => {
  /** Listed next to the fixture's own event, which knows neither. */
  const ALSO_LISTED = [
    {
      name: "chat.message",
      delivery: ["webhook"],
      inputSchema: {
        type: "object",
        properties: { channel: { type: "string" } },
        required: ["channel"],
      },
    },
    { name: "build.failed", delivery: ["poll"] },
  ];

  /** `refusal` answers the off-limits request in place of the fixture. */
  async function run(
    offLimits: EventsConformanceModeTarget,
    refusal?: (secret: string) => string
  ) {
    const subscribed: string[] = [];
    let secret = "";
    const baseFetch = (async (input, init) => {
      const { id, method, params } = JSON.parse(String(init?.body ?? "{}"));
      if (method === "events/subscribe") {
        subscribed.push(params.name);
        secret = params.delivery.secret;
        if (refusal && params.name === offLimits.eventName) {
          const error = { code: -32024, message: refusal(secret) };
          return Response.json({ jsonrpc: "2.0", id, error });
        }
      }
      const answer = await fetch(input, init);
      if (method !== "events/list") return answer;
      const also = ALSO_LISTED.map((type) => `${JSON.stringify(type)},`);
      const list = (await answer.text()).replace(
        '"events":[',
        `"events":[${also.join("")}`
      );
      return new Response(list, answer);
    }) as typeof fetch;
    const { checks } = await runRulesOnFixture({
      query: TRUSTED,
      connection: { baseFetch },
      config: {
        checkIds: ["events-10"],
        checkInputs: { "events-10": offLimits },
      },
    });
    const check = checks[0]!;
    return { check, status: rubricStatus(check), subscribed, secret };
  }

  it.each([
    [
      "a required argument is missing",
      { eventName: "chat.message" },
      /^Your arguments for "chat\.message" .* required property 'channel'/,
    ],
    [
      "an argument has the wrong type",
      { eventName: "fixture.changed", arguments: { workspace: 42 } },
      /^Your arguments for "fixture\.changed" .*workspace must be string/,
    ],
    [
      "the server does not allow an argument",
      { eventName: "fixture.changed", arguments: { workspce: "private" } },
      /^Your arguments for "fixture\.changed" .*additional properties/,
    ],
    [
      "the event has no webhook delivery",
      { eventName: "build.failed" },
      /^"build\.failed" has no webhook delivery/,
    ],
  ])(
    "is a Skip that says what to fix, and sends nothing, when %s",
    async (_why, offLimits, message) => {
      const { check, status, subscribed } = await run(offLimits);
      expect(status).toBe("Skip");
      expect(check.message).toMatch(message);
      expect(check.details?.missingInput).toBe("eventsEvent");
      expect(missingInputMessage(check)).toBe(check.message);
      expect(subscribed).toEqual([]);
    }
  );

  it("is a Skip when the run names an empty event", async () => {
    const { check, status } = await run({ eventName: " " });
    expect(status).toBe("Skip");
    expect(check.message).toMatch(/nobody told the check/);
  });

  it.each([
    ["an event that is not listed", { eventName: "fixture.chnged" }],
    [
      "a valid value that may be a wrong name",
      { eventName: "chat.message", arguments: { channel: "genral" } },
    ],
  ])(
    "asks for %s, and passes with the server's error",
    async (_, offLimits) => {
      const { check, status, subscribed } = await run(offLimits);
      expect(subscribed).toEqual(["fixture.changed", offLimits.eventName]);
      expect(status).toBe("Pass");
      expect(check.message).toMatch(/refused with -32023: NotFound$/);
    }
  );

  it("shows that error on one short line, without the signing secret", async () => {
    const { check, secret } = await run(
      { eventName: "chat.message", arguments: { channel: "team" } },
      (sent) => `no:\n${sent} \u001b[31m${sent.slice(6)} ${"x".repeat(500)}`
    );
    expect(secret).toMatch(/^whsec_.{8}/);
    expect(check.message).not.toContain(secret.slice(6));
    const [, error] = check.message.split("refused with -32024: ");
    expect(error).toMatch(/^no: whsec_<redacted> \[31mwhsec_<redacted> x+…$/);
    expect(error).toHaveLength(201);
  });
});

describe("a run whose receiver has only an http:// URL", () => {
  const run = (query: string, config: Partial<EventsConformanceConfig>) =>
    withEventsFixture({ query }, async ({ manager, serverId }) => {
      const receiver = await startEventsConformanceReceiver({});
      try {
        return await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver,
          ...config,
        });
      } finally {
        await receiver.close();
      }
    });

  it("is a Skip in every webhook check when the server refuses the URL", async () => {
    const webhookChecks = EVENTS_RULE_CHECKS.filter(({ modes }) =>
      modes.includes("webhook")
    ).map(({ id }) => id);
    // It lets any caller in, and refuses the URL before it could show that.
    const { checks } = await run(TRUSTED, {
      checkIds: webhookChecks,
      deliveryModes: ["webhook"],
      pushAndShoulds: true,
      // Without these, events-10 and events-5 do not subscribe at all.
      checkInputs: OFF_LIMITS,
      replayLimit: 1,
      triggerEvent: async () => {},
    });
    expect(
      checks.map((check) => [
        check.id,
        rubricStatus(check),
        check.details?.missingInput,
      ])
    ).toEqual(webhookChecks.map((id) => [id, "Skip", "eventsWebhookReceiver"]));
    const messageOf = (id: EventsRuleCheckId) =>
      checks.find((check) => check.id === id)?.message;
    expect(messageOf("events-8")).toMatch(/may be invalid for another reason/);
    expect(messageOf("events-9")).toMatch(/may only take an https webhook URL/);
  }, 30_000);

  it("costs such a server no points", async () => {
    const result = await run(TRUSTED, { checkIds: ["events-4", "events-9"] });
    expect(createEventsConformanceReport(result).score).toMatchObject({
      applicable: 1,
      score: 100,
      outcome: "passed",
      couldNotRun: 1,
    });
  }, 20_000);

  it("still sees a server that takes such a URL", async () => {
    const { checks } = await run(broken("http-url"), {
      checkIds: ["events-6", "events-7", "events-8", "events-9"],
    });
    expect(checks.map((check) => rubricStatus(check))).toEqual([
      "Pass",
      "Pass",
      "Fail",
      "Fail",
    ]);
  }, 20_000);
});

describe("events-8 and a server with a login", () => {
  /** Lets a request through to the fixture only with the right header. */
  async function behindLogin<T>(
    refusal: { status: number; body: string },
    use: (url: string, seen: http.IncomingHttpHeaders[]) => Promise<T>,
    fixtureUrl: string
  ): Promise<T> {
    const seen: http.IncomingHttpHeaders[] = [];
    const gate = http.createServer((request, response) => {
      seen.push(request.headers);
      if (request.headers["x-api-key"] !== "let-me-in") {
        response.writeHead(refusal.status, {
          "content-type": "application/json",
        });
        response.end(refusal.body);
        return;
      }
      const upstream = http.request(
        fixtureUrl,
        { method: request.method, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        }
      );
      request.pipe(upstream);
    });
    await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", resolve));
    const { port } = gate.address() as AddressInfo;
    try {
      return await use(`http://127.0.0.1:${port}/mcp`, seen);
    } finally {
      gate.closeAllConnections();
      await new Promise<void>((resolve) => gate.close(() => resolve()));
    }
  }

  it("leaves the login out, and is a Warning when nobody gets in without it", async () => {
    await withEventsFixture(
      { query: TRUSTED },
      async ({ manager, serverId, receiver }) => {
        const fixtureUrl = manager.getServerConfig(serverId)!.url!;
        await behindLogin(
          { status: 401, body: "{}" },
          async (url, seen) => {
            await manager.connectToServer("gated", {
              url,
              mcpProtocolVersion: "2026-07-28",
              accessToken: "a-token",
              requestInit: { headers: { "X-API-Key": "let-me-in" } },
            });
            const result = await runEventsRuleConformance({
              manager,
              serverId: "gated",
              profile: BETA_PROFILE_ID,
              receiver: receiver!,
              checkIds: ["events-8"],
            });
            expect(result.checks[0]!.message).toMatch(/does not let a caller/);
            expect(rubricStatus(result.checks[0]!)).toBe("Warning");
            const withoutKey = seen.filter((headers) => !headers["x-api-key"]);
            expect(withoutKey.length).toBeGreaterThan(0);
            for (const headers of withoutKey) {
              expect(headers.authorization).toBeUndefined();
            }
            // The run's own connection keeps its login and stays open.
            expect(manager.listServers()).toEqual(["fixture", "gated"]);
            await expect(manager.pingServer("gated")).resolves.toBeDefined();
          },
          fixtureUrl
        );
      }
    );
  }, 30_000);
});
