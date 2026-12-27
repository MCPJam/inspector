import { checkProperty } from "@mcpjam/testing/property";
import {
  taskGroupFailure,
  type MCPTasksCheckId,
  type MCPTasksRunOptions,
} from "@mcpjam/sdk/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/apis/mcp-conformance-api", () => ({
  runTasksConformance: server.run,
}));
import {
  runTaskConformanceGroups,
  type TaskSession,
} from "../run-task-conformance-groups";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const CHECKS: MCPTasksCheckId[] = [
  "tasks-inline-result",
  "tasks-ttl-shape",
  "tasks-cancel-ack-shape",
];
const LIMIT_MS = 100_000;

const passed = (ids: MCPTasksCheckId[]) => {
  const result = taskGroupFailure(ids, "", "server");
  result.checks = result.checks.map((check) => ({
    ...check,
    status: "passed" as const,
    skipReason: undefined,
    error: undefined,
  }));
  return result;
};

it("sends each group once, however often the page closes, and reports every check", async () => {
  const report = await checkProperty(
    async (draw) => {
      const checks = CHECKS.slice(0, 1 + draw.choice(2));
      const options: MCPTasksRunOptions = {
        toolName: "suite-tool",
        checkIds: checks,
        checkOverrides: Object.fromEntries(
          checks.map((id) => [
            id,
            { toolName: draw.pick([`${id}-tool`, "shared", ""]) },
          ]),
        ),
      };
      const began = Date.now();
      /** What a closed page leaves behind: the last state it saved. */
      let stored: string | undefined;
      const started = new Set<string>();
      /** Checks whose group was saved as on its way: the page may have sent it. */
      const claimed = new Set<string>();
      const answered = new Map<string, "passed" | "failed">();
      const polls = new Map<string, number>();
      let closed = false;
      let broken: string | undefined;

      for (let page = 0; page < 6; page += 1) {
        const closesAt = page < 5 ? draw.pick([99, 0, 1, 2, 3]) : 99;
        draw.note(
          closesAt === 99
            ? "a page that stays open"
            : `a page closed after ${closesAt} events`,
        );
        const alone = page === 0 && closesAt === 99 && draw.choice(3) === 3;
        if (closesAt !== 99) closed = true;
        let events = 0;
        let out = 0;
        const open = () => events <= closesAt;
        const session: TaskSession = {
          ...(stored ? { state: JSON.parse(stored) } : {}),
          save: async (state, _snapshot, group) => {
            if (!open()) broken ??= "a closed page saves nothing";
            events += 1;
            if (open()) {
              stored = JSON.stringify(state);
              group?.checkIds?.forEach((id) => claimed.add(id));
            }
            await Promise.resolve();
            return undefined;
          },
        };
        server.run.mockImplementation(async (_name, group) => {
          const ids: MCPTasksCheckId[] = group.checkIds;
          const name = ids.join("+");
          const resume = group.taskStep?.resume;
          draw.note(
            `${resume ? "polls" : "sends"} ${name} with ${group.toolName}`,
          );
          if (!open()) broken ??= "a closed page sends nothing";
          if (!alone && (!stored || !JSON.parse(stored).inFlight))
            broken ??= "saves before it sends";
          if (!resume && started.has(name))
            broken ??= "never sends a group twice";
          if (resume && Date.now() < resume.nextPollAt)
            broken ??= "waits for the time it was given";
          if (Date.now() >= began + LIMIT_MS)
            broken ??= "sends nothing past the limit";
          if (
            ids.some(
              (id) => options.checkOverrides?.[id]?.toolName !== group.toolName,
            )
          ) {
            broken ??= "calls the tool picked for the check";
          }
          started.add(name);
          if (++out > 1) broken ??= "sends one group at a time";
          const takes = draw.pick([10, 5_000]);
          await new Promise((done) => setTimeout(done, takes));
          out -= 1;
          const how = draw.pick(["passes", "is not done yet", "fails"]);
          events += 1;
          draw.note(
            `${name} ${how}${open() ? "" : ", but the page is closed"}`,
          );
          if (how === "fails") {
            if (open()) for (const id of ids) answered.set(id, "failed");
            throw new Error("Down");
          }
          const seen = (polls.get(name) ?? 0) + 1;
          polls.set(name, seen);
          if (how === "passes" || seen > 3) {
            if (open()) for (const id of ids) answered.set(id, "passed");
            return { success: true, result: passed(ids) };
          }
          const result = taskGroupFailure(
            ids,
            "pending",
            "server",
            group.toolName,
          );
          result.nextPoll = {
            taskId: name,
            wire: "extension",
            nextPollAt: Date.now() + draw.pick([0, 7_000]),
            parked: 0,
            answered: [],
            timeline: [],
          };
          return { success: true, result };
        });

        const run = runTaskConformanceGroups(
          "server",
          options,
          open,
          () => ({
            runTimeoutSeconds: 100,
            remainingRunTimeoutMs: began + LIMIT_MS - Date.now(),
          }),
          // Outside a saved run there is nothing to store.
          alone ? undefined : session,
        );
        let over = false;
        void run.finally(() => (over = true));
        // Longer than the run's limit, so a run that never ends shows.
        for (let step = 0; step < 30 && !over; step += 1)
          await vi.advanceTimersByTimeAsync(5_000);
        if (!over) return "ends";
        const result = await run;
        if (broken) return broken;
        if (!result) {
          if (closesAt === 99 && Date.now() < began + LIMIT_MS)
            return "a page that stays open finishes";
          draw.saw("closed or out of time");
          continue;
        }
        draw.saw("finished");
        const ids = result.checks.map((check) => check.id);
        if (String([...ids].sort()) !== String([...checks].sort()))
          return "reports each check once";
        for (const check of result.checks) {
          const blank = options.checkOverrides?.[check.id]?.toolName === "";
          if (blank !== (check.details?.missingInput !== undefined))
            return "asks for a missing tool";
          const how = answered.get(check.id);
          const { toolName } = options.checkOverrides![check.id]!;
          if (!alone && !blank && !claimed.has(check.id))
            return "skips no check it could have sent";
          if (how === "failed" && check.details?.toolName !== toolName)
            return "names the tool that failed";
          if (
            how === "failed" &&
            !closed &&
            !JSON.stringify(check).includes("Down")
          )
            return "says why it failed";
          if (how === "passed" && !closed && check.status !== "passed")
            return "keeps every answer it got";
          if (check.status === "passed" && how !== "passed")
            return "passes only on an answer";
          if (check.status !== "passed" && check.skipReason !== "could-not-run")
            return "else could not run";
          if (how === "passed" && check.status !== "passed")
            draw.saw("answer lost while saving");
        }
        return;
      }
    },
    { runs: 1_500, seed: 1 },
  );
  expect(report.saw["closed or out of time"]).toBeGreaterThan(300);
  expect(report.saw["answer lost while saving"]).toBeGreaterThan(50);
});
