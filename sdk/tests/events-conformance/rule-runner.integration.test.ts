import {
  SdkErrorCode,
  SdkHttpError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import {
  LOGIN_NEEDED_MESSAGE,
  LOGIN_REJECTED_MESSAGE,
} from "../../src/conformance-login.js";
import { missingInputMessage } from "../../src/conformance-input.js";
import { createEventsConformanceReport } from "../../src/conformance-report-events.js";
import { startEventsConformanceReceiver } from "../../src/events-conformance/receiver.js";
import {
  openRuleStream,
  requestRule,
} from "../../src/events-conformance/rules/context.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
} from "../../src/events-conformance/rules/types.js";
import {
  openCallback,
  subscribe,
  type SubscribeChanges,
} from "../../src/events-conformance/rules/webhook-probe.js";
import type { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import type { WireRequest } from "../client-rules/harness.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import { methodOf, paramsOf } from "../support/events-raw-requests.js";
import {
  answering,
  rubricStatus,
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";

/**
 * The runner every rule check goes through, with checks made up for this test,
 * against the dual-era fixture's switch URLs.
 */
function check<T>(
  observe: (ctx: RuleContext) => Promise<T>,
  more: Partial<EventsRuleCheck> = {}
): EventsRuleCheck {
  return {
    id: "events-1",
    title: "a check made up for this test",
    specLines: "1",
    modes: ["poll"],
    observe,
    grade: (seen) => ({
      verdict: seen === "bad" ? "failed" : "passed",
      message: String(seen),
    }),
    ...more,
  };
}

async function statusOf(
  made: EventsRuleCheck,
  options: Parameters<typeof runRulesOnFixture>[0] = {}
) {
  const result = await runRulesOnFixture({ checks: [made], ...options });
  expect(result.checks).toHaveLength(1);
  const [only] = result.checks;
  return { result, only: only!, status: rubricStatus(only!) };
}

describe("the Events rule check runner", () => {
  it("chooses the event type, lets the check probe, and reports its grade", async () => {
    const { result, only } = await statusOf(
      check(async (ctx) => {
        expect(ctx.target).toEqual({ name: FIXTURE_EVENT_NAME, arguments: {} });
        expect(ctx.modes).toEqual(["poll"]);
        const reply = await ctx.request("events/poll", ctx.target);
        return reply.ok ? "answered" : "bad";
      })
    );
    expect(only).toMatchObject({
      id: "events-1",
      status: "passed",
      strength: "MUST",
      message: "answered",
      details: { specLines: "1" },
    });
    expect(result).toMatchObject({ outcome: "passed", passed: true });
  });

  it("fails the run when a check fails", async () => {
    const { result, status } = await statusOf(check(async () => "bad"));
    expect(status).toBe("Fail");
    expect(result.outcome).toBe("failed");
  });

  it.each([
    ["the server has no Events", { query: "?off=events" }, "Skip"],
    [
      "the revision predates Events",
      { protocolVersion: "2025-11-25" as const },
      "Skip",
    ],
    ["events/list fails", { query: "?error=events/list" }, "Warning"],
  ])("never probes when %s", async (_why, options, expected) => {
    let probed = false;
    const { status } = await statusOf(
      check(async () => {
        probed = true;
        return "probed";
      }),
      options
    );
    expect(status).toBe(expected);
    expect(probed).toBe(false);
  });

  it("warns, and says why, when a check could not run or crashed", async () => {
    const gaveUp = await statusOf(
      check(async () => {
        throw new RuleCouldNotRun("no event arrived");
      })
    );
    expect(gaveUp.status).toBe("Warning");
    expect(gaveUp.only.message).toBe("no event arrived");
    const crashed = await statusOf(
      check(async () => {
        throw new TypeError("boom");
      })
    );
    expect(crashed.status).toBe("Warning");
    expect(crashed.only.message).toBe("the check stopped early: boom");
  });

  it("hides a webhook secret that the server quotes, in every message", async () => {
    const quoted = `refused whsec_${"a1B2".repeat(8)} here`;
    const hidden = "refused whsec_<redacted> here";
    const judged = await statusOf(check(async () => quoted));
    expect(judged.only.message).toBe(hidden);
    const stopped = await statusOf(
      check(async () => {
        throw new RuleCouldNotRun(quoted);
      })
    );
    expect(stopped.only.message).toBe(hidden);
  });

  it("stays inside the delivery modes the run can use", async () => {
    const modes = async (
      wanted: EventsRuleCheck["modes"],
      deliveryModes: EventsRuleCheck["modes"]
    ) => {
      let used: readonly string[] = [];
      const seen = await statusOf(
        check(
          async (ctx) => {
            used = ctx.modes;
            return "ok";
          },
          { modes: wanted }
        ),
        { config: { deliveryModes } }
      );
      return { used, status: seen.status, message: seen.only.message };
    };
    expect(
      await modes(["poll", "push", "webhook"], ["poll", "webhook"])
    ).toMatchObject({ used: ["poll", "webhook"], status: "Pass" });
    expect(await modes(["push"], ["poll", "webhook"])).toMatchObject({
      used: [],
      status: "Warning",
      message: expect.stringContaining("only poll and webhook delivery"),
    });
  });

  it("holds a push-only and a SHOULD check back until their switch is on", async () => {
    let mixedModes: readonly string[] = [];
    const pushOnly = check(async () => "ok", { modes: ["push"] });
    const mixed = check(
      async (ctx) => {
        mixedModes = ctx.modes;
        return "ok";
      },
      { id: "events-2", modes: ["poll", "push"] }
    );
    const should = check(async () => "ok", {
      id: "events-3",
      strength: "SHOULD",
    });
    const checks = [pushOnly, mixed, should];
    const off = await runRulesOnFixture({
      checks,
      config: { pushAndShoulds: false },
    });
    expect(off.checks.map(({ id }) => id)).toEqual(["events-2"]);
    expect(mixedModes).toEqual(["poll", "push"]);

    const on = await runRulesOnFixture({
      checks,
      config: { pushAndShoulds: true },
    });
    expect(on.checks.map(({ id }) => id)).toEqual([
      "events-1",
      "events-2",
      "events-3",
    ]);

    await expect(
      runRulesOnFixture({
        checks,
        config: { pushAndShoulds: false, checkIds: ["events-2", "events-3"] },
      })
    ).rejects.toThrow(
      "events-3 is off by default. Set MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS=1 to run the push-only and SHOULD checks."
    );
  });

  it("warns when the run names an event the server does not list", async () => {
    const { status, only } = await statusOf(
      check(async () => "ok"),
      {
        config: { checkInputs: { "events-1": { eventName: "no.such" } } },
      }
    );
    expect(status).toBe("Warning");
    expect(only.message).toContain("no.such");
  });

  describe("when events/list names a next page on every page", () => {
    const endlessList = (events: unknown[]) =>
      answering(({ method }) =>
        method === "events/list"
          ? { result: { resultType: "complete", events, nextCursor: "more" } }
          : undefined
      );

    it("warns that a type may be missing, and does not call the rule not applicable", async () => {
      const { status, only } = await statusOf(
        check(async () => "ok"),
        { connection: endlessList([]) }
      );
      expect(only.message).toMatch(/no event type .* in its first 20 pages/);
      expect(status).toBe("Warning");
    });

    it("still runs with an event type it did read", async () => {
      const type = { name: FIXTURE_EVENT_NAME, delivery: ["poll"] };
      const { status } = await statusOf(
        check(async () => "ok"),
        { connection: endlessList([type]) }
      );
      expect(status).toBe("Pass");
    });
  });

  it("picks an event type itself when the run names none", async () => {
    const { status } = await statusOf(
      check(async () => "ok"),
      {
        config: {
          targets: { poll: { eventName: "", trigger: { kind: "wait" } } },
        },
      }
    );
    expect(status).toBe("Pass");
  });

  it("fires the run's trigger once per call and journals it", async () => {
    const { result, status } = await statusOf(
      check(async (ctx) => {
        const start = await ctx.request("events/poll", {
          ...ctx.target,
          cursor: null,
        });
        if (!start.ok) return "bad";
        await ctx.trigger();
        const next = await ctx.request("events/poll", {
          ...ctx.target,
          cursor: start.result.cursor,
        });
        const events = next.ok ? next.result.events : undefined;
        return Array.isArray(events) && events.length === 1 ? "ok" : "bad";
      }),
      {
        events: { autoEmitMs: 0 },
        config: {
          checkInputs: {
            "events-1": {
              eventName: FIXTURE_EVENT_NAME,
              trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
            },
          },
        },
      }
    );
    expect(status).toBe("Pass");
    expect(result.triggers).toMatchObject([
      { triggerKind: "tool", label: expect.any(String), status: "completed" },
    ]);
  });

  it("hands a refused request to the check with its JSON-RPC code", async () => {
    const { only } = await statusOf(
      check(async (ctx) => {
        const reply = await ctx.request("events/poll", {
          name: "fixture.unknown",
          cursor: null,
        });
        return reply.ok ? "bad" : `refused with ${reply.code}`;
      })
    );
    expect(only.message).toBe("refused with -32023");
  });

  it("closes what a check left open and refuses an unknown id", async () => {
    const { result } = await statusOf(
      check(
        async (ctx) => {
          const stream = ctx.openStream({ ...ctx.target, cursor: null });
          const active = await stream.waitFor(
            (message) => message.method === "notifications/events/active",
            5_000
          );
          return active ? "opened" : "bad";
        },
        { modes: ["push"] }
      )
    );
    expect(result.outcome).toBe("passed");
    expect(result.cleanupErrors).toBeUndefined();
    await expect(
      runRulesOnFixture({
        checks: [check(async () => "ok")],
        config: { checkIds: ["events-9"] },
      })
    ).rejects.toThrow("Unknown rule check id: events-9");
  });
});

describe("one request of a check", () => {
  const params = { name: FIXTURE_EVENT_NAME, arguments: {}, cursor: null };

  it("opens no stream for a run that is already cancelled", async () => {
    const sent: WireRequest[] = [];
    await withEventsFixture({ sent }, async ({ manager, serverId }) => {
      const signal = AbortSignal.abort();
      const stream = openRuleStream(manager, serverId, params, signal);
      await vi.waitFor(() => expect(stream.end).toEqual({ kind: "closed" }));
    });
    expect(sent.map(methodOf)).not.toContain("events/stream");
  });

  it("does not connect again for a run that is already cancelled", async () => {
    const sent: WireRequest[] = [];
    await withEventsFixture({ sent }, async ({ manager, serverId }) => {
      await manager.disconnectServer(serverId);
      const before = sent.length;
      const signal = AbortSignal.abort();
      expect(
        await requestRule(manager, serverId, "events/poll", params, signal)
      ).toMatchObject({ ok: false });
      expect(sent.length).toBe(before);
    });
  });

  it("sends a stream's own _meta as given", async () => {
    const sent: WireRequest[] = [];
    const mine = { "com.example/trace": "abc" };
    await withEventsFixture({ sent }, async ({ manager, serverId }) => {
      const { signal } = new AbortController();
      const more = { ...params, _meta: mine };
      const stream = openRuleStream(manager, serverId, more, signal);
      await stream.waitFor(() => true, 5_000);
      await stream.close();
    });
    const opened = sent.find((one) => methodOf(one) === "events/stream");
    expect(paramsOf(opened!)._meta).toMatchObject(mine);
  });
});

describe("a run that lacks setup", () => {
  const needsReceiver = check(async () => "ok", { needsReceiver: true });

  it("skips a check that needs a receiver when it has none", async () => {
    const without = await statusOf(needsReceiver, { withoutReceiver: true });
    expect(without.status).toBe("Skip");
    expect(without.only.details).toEqual({
      specLines: "1",
      missingInput: "eventsWebhookReceiver",
    });
    expect((await statusOf(needsReceiver)).status).toBe("Pass");
  });

  it("skips a check that finds out itself that it needs a receiver", async () => {
    const { status, only } = await statusOf(
      check(async () => {
        throw new RuleCouldNotRun("webhook only", "eventsWebhookReceiver");
      })
    );
    expect(status).toBe("Skip");
    expect(only.message).toBe("webhook only");
  });

  it("can still pass without a receiver, but not on skips alone", async () => {
    const outcomeOf = async (...checks: EventsRuleCheck[]) =>
      (await runRulesOnFixture({ checks, withoutReceiver: true })).outcome;
    expect(await outcomeOf(needsReceiver)).toBe("incomplete");
    expect(
      await outcomeOf(needsReceiver, {
        ...check(async () => "ok"),
        id: "events-2",
      })
    ).toBe("passed");
  });

  /** Subscribes with the run's own webhook URL, and judges nothing. */
  const subscribing = (
    modes: EventsRuleCheck["modes"],
    changes?: SubscribeChanges
  ) =>
    check(
      async (ctx) => {
        const reply = await subscribe(ctx, await openCallback(ctx), changes);
        throw new RuleCouldNotRun(
          reply.ok ? "accepted" : `refused with ${reply.code}`
        );
      },
      { modes }
    );

  it.each([
    ["Skip", "refused, as the spec says", "", ["webhook"], /-32602/],
    [
      "Warning",
      "refused with another code",
      "&eventsSubscribe=http-url-32027",
      ["webhook"],
      /-32027/,
    ],
    [
      "Warning",
      "accepted",
      "&eventsSubscribe=http-url",
      ["webhook"],
      /accepted/,
    ],
    [
      "Warning",
      "refused, but the check can poll too",
      "",
      ["poll", "webhook"],
      /-32602/,
    ],
  ] as const)(
    "is a %s when the run's http:// webhook URL is %s",
    async (expected, _what, broken, modes, message) => {
      const receiver = await startEventsConformanceReceiver({});
      try {
        const { status, only } = await statusOf(subscribing(modes), {
          query: `?eventsCaller=trusted${broken}`,
          config: { receiver },
        });
        expect(only.message).toMatch(message);
        expect(status).toBe(expected);
      } finally {
        await receiver.close();
      }
    }
  );

  it("still warns about -32602 to a run with an https:// webhook URL", async () => {
    const { status, only } = await statusOf(
      subscribing(["webhook"], { secret: "too short" }),
      { query: "?eventsCaller=trusted" }
    );
    expect(only.message).toBe("refused with -32602");
    expect(status).toBe("Warning");
  });

  /** Polls once with `more`, and judges nothing. */
  const polling = (more: Record<string, unknown> = {}) =>
    check(async (ctx) => {
      const reply = await ctx.request("events/poll", {
        ...ctx.target,
        ...more,
      });
      throw new RuleCouldNotRun(
        reply.ok ? "accepted" : `refused with ${reply.code}`
      );
    });
  const requiresWorkspace = { events: { requiresWorkspace: true } };
  const withWorkspace = {
    checkInputs: {
      "events-1": {
        eventName: FIXTURE_EVENT_NAME,
        arguments: { workspace: "main" },
      },
    },
  };

  it("names the event fields the run left out", async () => {
    const { result, status, only } = await statusOf(
      polling(),
      requiresWorkspace
    );
    expect(only.message).toBe("refused with -32602");
    expect(status).toBe("Skip");
    expect(only.details?.missingInput).toBe("eventsEvent");
    expect(missingInputMessage(only)).toBe(
      `The event ${FIXTURE_EVENT_NAME} needs workspace. Add it in setup, then run again.`
    );
    expect(result.outcome).toBe("incomplete");
  });

  it.each([
    [
      "every required field was sent",
      polling({ cursor: "never issued" }),
      { ...requiresWorkspace, config: withWorkspace },
      "refused with -32602",
    ],
    [
      "the refusal has another code",
      polling({ name: "no.such.event" }),
      requiresWorkspace,
      "refused with -32023",
    ],
    [
      "the server took the request without the field",
      polling(),
      {},
      "accepted",
    ],
  ])("still warns when %s", async (_why, made, options, message) => {
    const { status, only } = await statusOf(made, options);
    expect(only.message).toBe(message);
    expect(status).toBe("Warning");
  });

  it("is incomplete, at no cost, when no check got a result and one needs input", async () => {
    const result = await runRulesOnFixture({
      ...requiresWorkspace,
      checks: [
        polling(),
        {
          ...check(async () => "ok"),
          id: "events-2",
          grade: () => ({ verdict: "not-applicable", message: "no replay" }),
        },
      ],
    });
    expect(result.outcome).toBe("incomplete");
    expect(createEventsConformanceReport(result)).toMatchObject({
      outcome: "incomplete",
      incompleteReason: `The event ${FIXTURE_EVENT_NAME} needs workspace. Add it in setup, then run again.`,
      score: { score: null, applicable: 0, couldNotRun: 1, notApplicable: 1 },
    });
  });

  /** Only a caller with a login may send this. The fixture says -32024 to others. */
  const unsubscribe = (ctx: RuleContext) =>
    ctx.request("events/unsubscribe", {
      ...ctx.target,
      delivery: { mode: "webhook", url: "https://receiver.test/hook" },
    });
  const needsLogin = check(async (ctx) => {
    const reply = await unsubscribe(ctx);
    if (reply.ok) return "ok";
    throw new RuleCouldNotRun(`refused with ${reply.code}`);
  });
  const needsStream = check(
    async (ctx) => {
      const end = await ctx.openStream(ctx.target).waitForEnd(5_000);
      throw new RuleCouldNotRun(`the stream ended: ${end?.kind}`);
    },
    { modes: ["push"] }
  );
  const signedIn: OAuthClientProvider = {
    redirectUrl: "http://127.0.0.1/callback",
    clientMetadata: { redirect_uris: ["http://127.0.0.1/callback"] },
    clientInformation: () => ({ client_id: "test" }),
    tokens: () => ({ access_token: "expired", token_type: "bearer" }),
    saveTokens: () => {},
    redirectToAuthorization: () => {},
    saveCodeVerifier: () => {},
    codeVerifier: () => "",
  };
  /** A server that answers `method` with HTTP 401. */
  const http401On = (method: string) => ({
    baseFetch: (async (input, init) =>
      String(init?.body).includes(`"method":"${method}"`)
        ? new Response("{}", { status: 401 })
        : fetch(input, init)) as typeof fetch,
  });

  it.each([
    ["-32024", needsLogin, {}, /-32024/],
    [
      "HTTP 401",
      needsLogin,
      { connection: http401On("events/unsubscribe") },
      /refused with null/,
    ],
    [
      "HTTP 401 on a stream",
      needsStream,
      { connection: http401On("events/stream") },
      /ended: error/,
    ],
    [
      "HTTP 401 on events/list",
      needsLogin,
      { connection: http401On("events/list") },
      /^events\/list failed/,
    ],
  ])(
    "skips what %s stops for want of a login",
    async (_what, made, options, why) => {
      const { result, only, status } = await statusOf(made, options);
      expect(status).toBe("Skip");
      expect(only.message).toMatch(why);
      expect(only.details).toMatchObject({
        missingInput: "login",
        missingInputMessage: LOGIN_NEEDED_MESSAGE,
      });
      expect(result.outcome).toBe("incomplete");
    }
  );

  it.each([
    ["token", { accessToken: "expired" }],
    // The client reports its 401 as another error than a token's.
    ["OAuth sign-in", { authProvider: signedIn }],
  ])(
    "says so when the server did not take the run's %s",
    async (_what, login) => {
      const { status, only } = await statusOf(needsLogin, {
        connection: { ...login, ...http401On("events/unsubscribe") },
      });
      expect(status).toBe("Skip");
      expect(only.details?.missingInputMessage).toBe(LOGIN_REJECTED_MESSAGE);
    }
  );

  it.each([
    ["a token", { accessToken: "a-token" }],
    [
      "a custom header, which may be one",
      { connection: { requestInit: { headers: { "X-API-Key": "a-key" } } } },
    ],
    [
      "a login that MCPJam adds on the way",
      { connection: { credentialSource: "mcpjam-backend" as const } },
    ],
  ])("still warns about -32024 to a run with %s", async (_login, options) => {
    const { status, only } = await statusOf(needsLogin, options);
    expect(only.message).toBe("refused with -32024");
    expect(status).toBe("Warning");
  });

  it("leaves a verdict, and a check that stopped for another reason, alone", async () => {
    const failed = await statusOf(
      check(async (ctx) => ((await unsubscribe(ctx)).ok ? "ok" : "bad"))
    );
    expect(failed.status).toBe("Fail");
    expect(failed.only.details).toEqual({ specLines: "1" });
    const quiet = await statusOf(
      check(async (ctx) => {
        ctx.addCleanup(async () => void (await unsubscribe(ctx)));
        throw new RuleCouldNotRun("no event arrived");
      })
    );
    expect(quiet.status).toBe("Warning");
  });
});

describe("requestRule on an HTTP error status", () => {
  const answerWith = (text: string, status = 403) => {
    const manager = {
      probeServerEvents: () =>
        Promise.reject(
          new SdkHttpError(
            SdkErrorCode.ClientHttpNotImplemented,
            `HTTP ${status}`,
            { status, statusText: "", text }
          )
        ),
    } as unknown as MCPClientManager;
    return requestRule(
      manager,
      "srv",
      "events/subscribe",
      {},
      new AbortController().signal
    );
  };

  it("reads the JSON-RPC error in the body", async () => {
    const error = { code: -32024, message: "Forbidden" };
    expect(
      await answerWith(JSON.stringify({ jsonrpc: "2.0", id: 1, error }))
    ).toEqual({ ok: false, ...error });
  });

  it.each(["<html>Sign in</html>", "{oops", '{"error":"denied"}', ""])(
    "reports no code for a body that is not one: %j",
    async (body) => {
      expect(await answerWith(body)).toEqual({
        ok: false,
        code: null,
        message: "HTTP 403",
      });
    }
  );

  it("marks a 401, with or without a JSON-RPC error", async () => {
    expect(await answerWith("", 401)).toEqual({
      ok: false,
      code: null,
      message: "HTTP 401",
      unauthorized: true,
    });
    const error = { code: -32001, message: "Unauthorized" };
    expect(
      await answerWith(JSON.stringify({ jsonrpc: "2.0", id: 1, error }), 401)
    ).toEqual({ ok: false, ...error, unauthorized: true });
  });
});
