import type { DirectoryToolCallEvidence } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { toCallRecord } from "../call-ledger.js";
import { isStopSignal, ReadinessLeaseLostError } from "../runner.js";
import {
  executeDirectoryTestPlan,
  type TestPlanCallRequest,
} from "../test-plan-executor.js";
import {
  OK,
  sampleAnswer,
  samplePlan,
  TOOLS,
  storedCall,
} from "./test-plan-fixtures.js";

/** How the server answers a call, and whether its tool may have run. */
const ANSWERS = {
  "as asked": { ran: true, answer: sampleAnswer },
  "without the new id": { ran: true, answer: () => OK },
  "with a tool error": {
    ran: true,
    answer: () => ({ status: 200, result: { isError: true } }),
  },
  "with a 500": { ran: true, answer: () => ({ status: 500 }) },
  "with a 401": { ran: false, answer: () => ({ status: 401 }) },
  "not at all": {
    ran: true,
    answer: () => ({ unreachable: true, error: "reset" }),
  },
} satisfies Record<
  string,
  {
    ran: boolean;
    answer: (request: TestPlanCallRequest) => DirectoryToolCallEvidence;
  }
>;

const EFFECT = new Map(
  samplePlan().tools.map((entry) => [entry.tool, entry.effect]),
);
const turns = async (count: number) => {
  for (let at = 0; at < count; at += 1) await Promise.resolve();
};

it("never repeats a write, whenever its worker dies and however the server answers", async () => {
  const report = await checkProperty(
    async (draw) => {
      const plan = samplePlan();
      plan.budget.concurrency = 1 + draw.choice(2);
      plan.budget.maxCalls = draw.pick([20, 20, 4, 2]);
      const rows = new Map<string, ReturnType<typeof storedCall>>();
      const sentCases = new Set<string>();
      /** Writes whose tool may have run. */
      const done = new Set<string>();
      let created = false;
      let broken: string | undefined;

      for (let life = 0, lives = 1 + draw.choice(2); life < lives; life += 1) {
        const dies = draw.pick([
          "no",
          "loses its lease",
          "is cancelled",
          "loses the ledger",
        ]);
        const at = draw.choice(9);
        draw.note(
          `worker ${life + 1}: ${dies === "no" ? "finishes" : `${dies} at step ${at}`}`,
        );
        const controller = new AbortController();
        let steps = 0;
        let dead = false;
        const out = new Map<string, boolean>();
        const execution = await executeDirectoryTestPlan({
          plan,
          tools: TOOLS,
          ledger: [...rows.values()],
          signal: controller.signal,
          casesBy: Infinity,
          cleanupBy: Infinity,
          record: async (write) => {
            if (dead) broken ??= "a stopped worker records nothing more";
            await turns(draw.choice(2));
            const step = steps++;
            if (step === at && dies === "loses its lease") {
              // Two real answers never land in the same instant.
              void turns(6).then(() => (dead = true));
              throw new ReadinessLeaseLostError();
            }
            if (step >= at && dies === "loses the ledger")
              throw new Error("HTTP 503");
            const call = toCallRecord(write)!;
            rows.set(write.callKey, call);
            draw.note(`${write.phase} ${write.callKey}`);
            return { kind: "recorded", call };
          },
          send: async (request) => {
            const { id } = request.testCase;
            const how = draw.pick(Object.keys(ANSWERS)) as keyof typeof ANSWERS;
            draw.note(`sends ${id}, answered ${how}`);
            const writes = EFFECT.get(request.tool) !== "read";
            if (dead) broken ??= "a stopped worker sends nothing more";
            if (rows.get(id)?.phase !== "started")
              broken ??= "records a call before it is sent";
            if (done.has(id)) broken ??= "never sends a write twice";
            if (writes ? out.size > 0 : [...out.values()].some(Boolean)) {
              broken ??= "a write runs alone";
            }
            const target = request.arguments.projectId;
            if (
              writes &&
              target !== undefined &&
              (target !== "proj_scratch" || !created)
            ) {
              broken ??= "changes only the project it created";
            }
            if (ANSWERS[how].ran && writes) done.add(id);
            if (!id.startsWith("cleanup:")) sentCases.add(id);
            out.set(id, writes);
            if (out.size > plan.budget.concurrency)
              broken ??= "keeps to the concurrency";
            if (out.size > 1) draw.saw("side by side");
            await turns(draw.choice(3));
            if (steps >= at && dies === "is cancelled") {
              dead = true;
              controller.abort();
            }
            out.delete(id);
            const evidence = ANSWERS[how].answer(request);
            if (request.tool === "create_project" && "captured" in evidence)
              created = true;
            return evidence;
          },
        }).catch((error: unknown) => error);
        await turns(20);

        if (broken) return broken;
        if (sentCases.size > plan.budget.maxCalls) return "keeps to the budget";
        if (execution instanceof Error) {
          if (!isStopSignal(execution)) throw execution;
          draw.saw("died");
          continue;
        }
        const { stopped, calls, cleanup } = execution as Awaited<
          ReturnType<typeof executeDirectoryTestPlan>
        >;
        // With no ledger it sends nothing more, not even a cleanup.
        if (dies === "loses the ledger" && steps > at) continue;
        const known = rows.get("create_project#valid")?.captured;
        if (known && !cleanup.length)
          return "removes what an earlier worker created";
        if (known && life > 0) draw.saw("cleaned up later");
        if (stopped) continue;
        if (calls.length < (known ? 6 : 4)) return "leaves no case out";
        if (calls.some((call) => call.phase === "started"))
          return "knows how each call ended";
      }
    },
    { runs: 6_000, seed: 1 },
  );
  for (const label of ["died", "side by side", "cleaned up later"]) {
    expect(report.saw[label], label).toBeGreaterThan(200);
  }
});

it("runs a call that creates a record alone, even when its tool says it only reads", async () => {
  const plan = samplePlan();
  plan.budget.concurrency = 3;
  plan.tools = plan.tools.map((entry) =>
    entry.tool === "create_project" ? { ...entry, effect: "read" } : entry,
  );
  const inspect = plan.cases.find(({ id }) => id === "get_project#valid")!;
  const create = plan.cases.find(({ creates }) => creates)!;
  // The last case reads the new record, so it needs the id the create returns.
  plan.cases = [
    inspect,
    create,
    {
      ...inspect,
      id: "get_project#new",
      arguments: { projectId: { $fixture: "scratchProject", value: "id" } },
    },
  ];
  const out = new Set<string>();
  const sent: string[] = [];
  await executeDirectoryTestPlan({
    plan,
    tools: TOOLS,
    ledger: [],
    casesBy: Infinity,
    cleanupBy: Infinity,
    record: async (write) => ({
      kind: "recorded",
      call: toCallRecord(write)!,
    }),
    send: async (request) => {
      const { id } = request.testCase;
      sent.push(id);
      out.add(id);
      if (out.has(create.id)) expect([...out]).toEqual([create.id]);
      await turns(3);
      out.delete(id);
      return sampleAnswer(request);
    },
  });
  expect(sent.slice(0, 3)).toEqual(plan.cases.map(({ id }) => id));
});

// The plan was written by a model, so nothing before this point has to have
// caught a case its own tool entry rules out.
it("sends a case only when its tool's entry allows it, and every one that it does", async () => {
  const ACTIONS = [
    "run",
    "negative-only",
    "excluded",
    "not in the plan",
  ] as const;
  await checkProperty(
    async (draw) => {
      const plan = samplePlan();
      plan.budget.concurrency = 2;
      const tool = draw.pick(["list_projects", "rename_project"]);
      const action = draw.pick(ACTIONS);
      plan.tools = plan.tools.flatMap((entry) => {
        if (entry.tool !== tool) return [entry];
        return action === "not in the plan" ? [] : [{ ...entry, action }];
      });
      const kinds = draw.pick([
        ["valid"],
        ["negative"],
        ["valid", "negative"],
      ] as const);
      plan.cases = kinds.map((kind) => ({
        id: `${tool}#${kind}`,
        tool,
        kind,
        arguments: {},
      }));
      const sent: string[] = [];
      await executeDirectoryTestPlan({
        plan,
        tools: TOOLS,
        ledger: [],
        casesBy: Infinity,
        cleanupBy: Infinity,
        record: async (write) => ({
          kind: "recorded",
          call: toCallRecord(write)!,
        }),
        send: async ({ testCase }) => {
          sent.push(testCase.kind);
          return OK;
        },
      });
      draw.note(`${action}: ${kinds.join()} sent ${sent.join()}`);
      const allowed: Record<(typeof ACTIONS)[number], readonly string[]> = {
        run: ["valid", "negative"],
        "negative-only": ["negative"],
        excluded: [],
        "not in the plan": [],
      };
      if (sent.some((kind) => !allowed[action].includes(kind)))
        return "sends no case it rules out";
      if (
        kinds.some(
          (kind) => allowed[action].includes(kind) && !sent.includes(kind),
        )
      ) {
        return "sends each case it allows";
      }
    },
    { everyCase: true, maxCases: 30 },
  );
});

it("sends nothing more once the ledger says the run has made too many calls", async () => {
  await checkProperty(
    async (draw) => {
      const plan = samplePlan();
      const last = draw.choice(plan.cases.length - 1);
      const sent: string[] = [];
      const { stopped } = await executeDirectoryTestPlan({
        plan,
        tools: TOOLS,
        ledger: [],
        casesBy: Infinity,
        cleanupBy: Infinity,
        record: async (write) => {
          const full = write.phase === "started" && sent.length >= last;
          if (full) return { kind: "refused", error: "too_many_calls" };
          return { kind: "recorded", call: toCallRecord(write)! };
        },
        send: async (request) => {
          sent.push(request.testCase.id);
          return sampleAnswer(request);
        },
      });
      draw.note(
        `room for ${last}, sent ${sent.join()}, stopped by ${stopped?.by}`,
      );
      if (sent.length !== last) return "sends what fits, and no more";
      if (stopped?.by !== "budget") return "says the budget stopped it";
    },
    { everyCase: true, maxCases: 10 },
  );
});
