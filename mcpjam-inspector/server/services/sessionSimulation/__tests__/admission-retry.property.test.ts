import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AdmissionWaitBudget, withAdmissionRetry } from "../admission-retry";

const refused = (body: object) =>
  new Error(
    `swarm-agent https://example.test/turn failed (429): ${JSON.stringify(body)}`,
  );

/** What a call can answer, and whether nothing ran, so asking again is safe. */
const WAITS = {
  "credits held": () =>
    refused({
      code: "user_rate_limit",
      refusalReason: "holds_committed",
      retryAfter: 15_000,
    }),
  "held, asks for an hour": () =>
    refused({
      code: "user_rate_limit",
      refusalReason: "holds_committed",
      retryAfter: 3_600_000,
    }),
  "MCPJam busy": () =>
    refused({ code: "spending_reservation_busy", retryAfter: -5 }),
  "busy, recorded": () =>
    Object.assign(new Error("Spending approval timed out"), {
      name: "RecordedAssistantTurnError",
      refusal: { code: "spending_reservation_busy" },
    }),
};
const ENDS = {
  "credits spent": () =>
    refused({ code: "user_rate_limit", refusalReason: "allowance_exhausted" }),
  "wallet locked": () =>
    refused({ code: "wallet_locked", refusalReason: "holds_committed" }),
  "provider limit": () => new Error("provider 429"),
  // Its tools may have run. A second try would run them, and charge, twice.
  "partly run turn": () =>
    Object.assign(WAITS["credits held"](), {
      name: "RecordedAssistantTurnError",
    }),
  "held, in a sentence": () =>
    new Error(
      "MCPJam model limit reached for the moment. (user_rate_limit, HTTP 429)",
    ),
  "not an error": () => "stopped",
};
const ANSWERS = { ...WAITS, ...ENDS, done: () => undefined };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("lets a session wait five minutes in all, unless told otherwise", () => {
  expect(new AdmissionWaitBudget().remainingMs).toBe(5 * 60_000);
});

it("asks again only after a wait that ran nothing, within the session's budget", async () => {
  const report = await checkProperty(
    async (draw) => {
      const jitter = draw.pick([0, 0.5, 0.999]);
      vi.spyOn(Math, "random").mockReturnValue(jitter);
      const attempts = 1 + draw.choice(4);
      const budget = new AdmissionWaitBudget(
        draw.pick([undefined, 40_000, 1]),
        attempts,
      );
      const controller = new AbortController();
      const budgetAtStart = budget.remainingMs;
      let waited = 0;
      let elapsed = 0;
      let resumed = 0;
      let waits = 0;

      // Two calls of one session, one after the other, share the budget.
      for (const name of ["persona", "host"]) {
        const script = draw.list(6, () => draw.pick(Object.keys(ANSWERS)));
        const thrown: unknown[] = [];
        let calls = 0;
        const stopAt = draw.pick([undefined, 0, 1]);
        const startedAt = Date.now();
        const settled = withAdmissionRetry(
          async () => {
            const answer = script[calls++] ?? "done";
            draw.note(`${name}: ${answer}`);
            if (answer === "done") return "done";
            thrown.push(ANSWERS[answer as keyof typeof ANSWERS]());
            throw thrown.at(-1);
          },
          {
            budget,
            signal: controller.signal,
            onWait: (ms) => {
              waits += 1;
              waited += ms;
              draw.note(`waits ${ms} ms`);
              if (ms < 2_500 || ms > 60_000) throw new Error("odd wait");
              if (waits - 1 === stopAt)
                setTimeout(() => controller.abort(), ms / 2);
              return () => void (resumed += 1);
            },
          },
        )
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          )
          .finally(() => (elapsed += Date.now() - startedAt));
        await vi.runAllTimersAsync();
        const result = await settled;
        if (resumed !== waits) return "every wait gives the clock back";
        if (controller.signal.aborted ? elapsed >= waited : elapsed < waited) {
          return "waits as long as it says, or until it is stopped";
        }
        if (waited > budgetAtStart) return "never waits past the budget";
        if (budget.remainingMs !== budgetAtStart - waited)
          return "counts each wait";
        if (calls > attempts) return "never asks more often than allowed";
        const repeated = script.slice(0, calls - 1);
        if (repeated.some((answer) => !(answer in WAITS))) {
          return "never repeats a call that ended, or may have run";
        }
        if (controller.signal.aborted) {
          draw.saw("stopped");
          const { error } = result as { error?: Error };
          return (
            error?.name !== "AbortError" && "a stopped run asks nothing more"
          );
        }
        const last = script[calls - 1] ?? "done";
        if (last === "done") {
          if (!("value" in result)) return "a success is the answer";
          if (calls > 1) draw.saw("recovered");
          continue;
        }
        if (!("error" in result) || result.error !== thrown.at(-1)) {
          return "the last refusal is the one reported";
        }
        if (last in WAITS) {
          draw.saw("gave up");
          if (calls < attempts && budget.remainingMs > 60_000) {
            return "does not give up early";
          }
        }
      }
    },
    { runs: 4_000, seed: 1 },
  );
  for (const label of ["stopped", "recovered", "gave up"]) {
    expect(report.saw[label], label).toBeGreaterThan(200);
  }
});
