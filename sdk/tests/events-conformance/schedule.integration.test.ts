import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventsDeadline } from "../../src/events-conformance/deadline.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import type {
  EventsRuleCheck,
  RuleContext,
} from "../../src/events-conformance/rules/types.js";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import { FIXTURE_EVENT_NAME } from "../support/dual-era-events.js";
import { runRulesOnFixture } from "../support/events-rule-run.js";

function probe(
  id: EventsRuleCheck["id"],
  observe: (ctx: RuleContext) => Promise<void>,
  usesTrigger = false
): EventsRuleCheck {
  return {
    id,
    title: id,
    specLines: "1",
    modes: ["poll"],
    usesTrigger,
    observe,
    grade: () => ({ verdict: "passed", message: "complete" }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Events run scheduling", () => {
  it("defaults to five minutes and cannot renew a parent's shorter budget", async () => {
    vi.useFakeTimers();
    const parent = createEventsDeadline({});
    expect(parent.remainingMs()).toBe(300_000);
    vi.advanceTimersByTime(298_000);
    const check = createEventsDeadline({
      remainingRunTimeoutMs: parent.remainingMs(),
      runTimeoutSeconds: 10,
    });
    vi.advanceTimersByTime(2_000);
    expect(check.timedOut()).toBe(true);
    expect(parent.timedOut()).toBe(true);
    check.dispose();
    parent.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("charges stalled setup to the same clock and starts no checks", async () => {
    vi.useFakeTimers();
    const manager = new MCPClientManager();
    vi.spyOn(manager, "ensureEventsSupport").mockReturnValue(
      new Promise(() => {})
    );
    const observe = vi.fn(async () => {});
    const run = runEventsRuleConformance(
      {
        manager,
        serverId: "fixture",
        profile: BETA_PROFILE_ID,
        runTimeoutSeconds: 10,
      },
      [probe("events-4", observe)]
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await run).toMatchObject({
      timedOut: true,
      outcome: "incomplete",
      durationMs: 10_000,
      checks: [{ details: { interruption: "not started" } }],
    });
    expect(observe).not.toHaveBeenCalled();
  });

  it("overlaps safe requests, runs triggers before observers, and waits for cleanup", async () => {
    const log: string[] = [];
    const checkpoints: string[][] = [];
    let ready!: () => void;
    const probed = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let saving = false;
    const result = await runRulesOnFixture({
      checks: [
        probe("events-3", async () => {
          log.push("observe");
        }),
        probe("events-4", async () => {
          log.push("request");
          ready();
        }),
        probe(
          "events-19",
          async (ctx) => {
            log.push("trigger");
            await probed;
            ctx.addCleanup(async () => {
              await ctx.sleep(5);
              log.push("closed");
            });
          },
          true
        ),
      ],
      config: {
        runTimeoutSeconds: 2,
        checkInputs: {
          "events-19": {
            eventName: FIXTURE_EVENT_NAME,
            trigger: { kind: "tool", toolName: "emit" },
          },
        },
        async onCheckComplete(snapshot) {
          expect(saving).toBe(false);
          saving = true;
          await new Promise((resolve) => setTimeout(resolve, 10));
          checkpoints.push(snapshot.checks.map((check) => check.id));
          saving = false;
        },
      },
    });
    expect(log).toEqual(["trigger", "request", "closed", "observe"]);
    expect(checkpoints.map((ids) => ids.length)).toEqual([1, 2, 3]);
    expect(result.checks.map((check) => check.id)).toEqual([
      "events-3",
      "events-4",
      "events-19",
    ]);
    expect(result.summary.passed).toBe(3);
  });

  it("keeps completed grades and freezes the in-flight trigger on cancellation", async () => {
    const controller = new AbortController();
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const snapshots: string[] = [];
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const result = await runRulesOnFixture({
      checks: [
        probe("events-3", async () => {
          throw new Error("must not run");
        }),
        probe("events-4", async () => {
          await started;
        }),
        probe("events-19", async (ctx) => ctx.trigger(), true),
      ],
      config: {
        runTimeoutSeconds: 2,
        signal: controller.signal,
        triggerEvent: async () => {
          began();
          await stalled;
        },
        onTriggerUpdate: (entries) => {
          snapshots.push(entries[0]!.status);
        },
        onCheckComplete: async () => {
          controller.abort();
        },
      },
    });
    expect(result).toMatchObject({
      outcome: "incomplete",
      cancelled: true,
      checks: [
        { id: "events-3", details: { interruption: "not started" } },
        { id: "events-4", status: "passed" },
        {
          id: "events-19",
          details: {
            interruption: "interrupted",
            triggers: [{ status: "cancelled" }],
          },
        },
      ],
      triggers: [
        { status: "cancelled", note: expect.stringContaining("unknown") },
      ],
    });
    expect(snapshots).toContain("started");
    const final = structuredClone(result);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result).toEqual(final);
    expect(snapshots).not.toContain("completed");
  });
});

it("releases a delayed slot even after the check has returned", async () => {
  const controller = new AbortController();
  let allocate!: () => void;
  const delayed = new Promise<void>((resolve) => {
    allocate = resolve;
  });
  const release = vi.fn(async () => {});
  const result = await runRulesOnFixture({
    checks: [
      probe("events-19", async (ctx) => {
        controller.abort();
        await delayed;
        ctx.addCleanup(release);
      }),
    ],
    config: { signal: controller.signal },
  });
  expect(result.cancelled).toBe(true);
  expect(release).not.toHaveBeenCalled();
  allocate();
  await delayed;
  expect(release).toHaveBeenCalledOnce();
});
