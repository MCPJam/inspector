import { SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { requestRule } from "../../src/events-conformance/rules/context.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleContext,
} from "../../src/events-conformance/rules/types.js";
import type { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import { rubricStatus, runRulesOnFixture } from "../support/events-rule-run.js";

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

  it("warns when a check that needs a receiver has none", async () => {
    const needy = check(async () => "ok", { needsReceiver: true });
    expect((await statusOf(needy, { withoutReceiver: true })).status).toBe(
      "Warning"
    );
    expect((await statusOf(needy)).status).toBe("Pass");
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

  it("holds a push-only check back until the push switch is on", async () => {
    let mixedModes: readonly string[] = [];
    const pushOnly = check(async () => "ok", { modes: ["push"] });
    const mixed = check(
      async (ctx) => {
        mixedModes = ctx.modes;
        return "ok";
      },
      { id: "events-2", modes: ["poll", "push"] }
    );
    const off = await runRulesOnFixture({
      checks: [pushOnly, mixed],
      config: { pushChecks: false },
    });
    expect(off.checks.map(({ id }) => id)).toEqual(["events-2"]);
    expect(mixedModes).toEqual(["poll", "push"]);

    const on = await runRulesOnFixture({
      checks: [pushOnly, mixed],
      config: { pushChecks: true },
    });
    expect(on.checks.map(({ id }) => id)).toEqual(["events-1", "events-2"]);

    await expect(
      runRulesOnFixture({
        checks: [pushOnly, mixed],
        config: { pushChecks: false, checkIds: ["events-1", "events-2"] },
      })
    ).rejects.toThrow(
      "events-1 is a push-only check. Set MCPJAM_CONFORMANCE_EVENTS_PUSH=1 to run the push-only checks."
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

describe("requestRule on an HTTP error status", () => {
  const answerWith = (text: string) => {
    const manager = {
      probeServerEvents: () =>
        Promise.reject(
          new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, "HTTP 403", {
            status: 403,
            statusText: "Forbidden",
            text,
          })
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
});
