import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPersonaClientDriver } from "../../../services/sessionSimulation/persona-client-driver.js";
import { jamroomApprovalTimings } from "../qa-native-approval.js";
import { JourneyRunStreamHub } from "../../../services/sessionSimulation/swarm-stream-hub.js";
import { swarmEventToEvalPayload } from "../../../../shared/swarm-stream-events.js";

describe("Jamroom native approval timing", () => {
  beforeEach(() => {
    vi.stubEnv("ENVIRONMENT", "preview");
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.stubEnv("RAILWAY_PROJECT_ID", "d22e50d2-c900-42bd-b10a-8bb405cfbd59");
    vi.stubEnv("RAILWAY_ENVIRONMENT_ID", "467139c3-7214-4a17-9f37-c8752fafe663");
    vi.stubEnv("RAILWAY_SERVICE_NAME", "jr-approval-12345678");
    vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "template");
    vi.stubEnv("RAILWAY_SERVICE_ID", "disposable");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("recognizes a cloned room environment only on the Jamroom template service", () => {
    vi.stubEnv("RAILWAY_ENVIRONMENT_ID", "clone");
    vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "jr-approval-12345678");
    vi.stubEnv("RAILWAY_SERVICE_NAME", "inspector");
    const emit = vi.fn();
    expect(jamroomApprovalTimings(emit)).toBeUndefined();
    vi.stubEnv("RAILWAY_SERVICE_ID", "75f13196-2f07-457f-81d6-c9517cf554d1");
    expect(jamroomApprovalTimings(emit)).toBeDefined();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ stage: "armed" }));
  });

  it.each([
    ["ENVIRONMENT", "production"],
    ["RAILWAY_ENVIRONMENT_ID", "other"],
    ["RAILWAY_SERVICE_NAME", "jr-approval"],
    ["RAILWAY_PROJECT_ID", "other"],
    ["VITE_MCPJAM_HOSTED_MODE", "false"],
  ])("does not emit for %s=%s", (key, value) => {
    vi.stubEnv(key, value);
    const emit = vi.fn();
    expect(jamroomApprovalTimings(emit)).toBeUndefined();
    expect(emit).not.toHaveBeenCalled();
  });

  it.each([
    [
      '{"action":"approve"}',
      true,
      ["response", "persona_approved", "presenting"],
    ],
    ['{"action":"deny"}', false, ["response", "persona_denied", "presenting"]],
    ["private response", false, ["response", "invalid"]],
  ] as const)(
    "keeps the decision and streams only timings for %s",
    async (reply, approved, stages) => {
      const hub = new JourneyRunStreamHub();
      const envelope = {
        runId: "r",
        hostId: "h",
        chatSessionId: "c",
        sessionIndex: 0,
      };
      const start = jamroomApprovalTimings((event) =>
        hub.emit({ ...envelope, ...event }),
      )!;
      const driver = createPersonaClientDriver({
        turnSignal: () => new AbortController().signal,
        choose: async () => reply,
        present: async () => {},
      });
      expect(
        await driver.approve(
          "private tool",
          "private server",
          "private id",
          undefined,
          { message: "private input" },
          undefined,
          start(),
        ),
      ).toBe(approved);
      const events = hub.getBuffer();
      expect(
        events
          .map(swarmEventToEvalPayload)
          .every((payload) => payload === null),
      ).toBe(true);
      expect(events).toEqual(
        ["armed", "driver", "persona_requested", ...stages].map((stage, i) => ({
          ...envelope,
          type: "qa_native_approval",
          sequence: i ? 1 : 0,
          stage,
          elapsedMs: expect.any(Number),
        })),
      );
    },
  );

  it("distinguishes failure to present a valid approval from an unavailable persona", async () => {
    const emit = vi.fn();
    const start = jamroomApprovalTimings(emit)!;
    const driver = createPersonaClientDriver({
      turnSignal: () => new AbortController().signal,
      choose: vi
        .fn()
        .mockRejectedValueOnce(new Error("private"))
        .mockResolvedValue('{"action":"approve"}'),
      present: async () => {
        throw new Error("private");
      },
    });
    for (const id of ["one", "two"]) {
      expect(
        await driver.approve(
          "echo",
          "s",
          id,
          undefined,
          {},
          undefined,
          start(),
        ),
      ).toBe(false);
    }
    expect(emit.mock.calls.map(([event]) => event.stage)).toEqual([
      "armed",
      "driver",
      "persona_requested",
      "unavailable",
      "driver",
      "persona_requested",
      "response",
      "persona_approved",
      "presenting",
      "unavailable",
    ]);
    expect(JSON.stringify(emit.mock.calls)).not.toContain("private");
  });

  it("separates timeout from cancellation and observes a late reply without authorizing it", async () => {
    const timeout = new AbortController();
    const turn = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
    const reply = Promise.withResolvers<string>();
    const emit = vi.fn();
    const start = jamroomApprovalTimings(emit)!;
    const driver = createPersonaClientDriver({
      turnSignal: () => turn.signal,
      choose: () => reply.promise,
    });
    const slow = driver.approve(
      "echo",
      "s",
      "one",
      undefined,
      {},
      undefined,
      start(),
    );
    timeout.abort();
    expect(await slow).toBe(false);
    const cancelled = driver.approve(
      "echo",
      "s",
      "two",
      undefined,
      {},
      undefined,
      start(),
    );
    turn.abort();
    expect(await cancelled).toBe(false);
    reply.resolve('{"action":"approve"}');
    await reply.promise;
    expect(
      emit.mock.calls.map(([event]) => [event.sequence, event.stage]),
    ).toEqual([
      [0, "armed"],
      [1, "driver"],
      [1, "persona_requested"],
      [1, "timeout"],
      [2, "driver"],
      [2, "persona_requested"],
      [2, "cancelled"],
      [1, "late_response"],
      [2, "late_response"],
    ]);
    expect(driver.takeReceipts().map((receipt) => receipt.outcome)).toEqual([
      "expired",
      "expired",
    ]);
  });
});
