import { describe, expect, it } from "vitest";
import {
  createEvalCasesOperation,
  createEvalSuiteOperation,
} from "../../src/platform/operations.js";
import { PROPOSE_EVAL_CASES_SIZE_BUDGET } from "../../src/platform/propose-eval-cases-operation.js";
import {
  chat,
  GOAL_TEXT,
  row,
  RUN,
  setup,
  transcript,
} from "../fixtures/propose-eval-cases.js";

describe("propose_eval_cases for listed sessions", () => {
  it("proposes each session, skipping one it can't read and one with no trace", async () => {
    const { propose } = setup({
      chats: {
        plain: chat("Find Q3 by hand", { goalRunId: null }),
        untraced: chat("Untraced", { goalRunId: null, turnCount: 0 }),
        s2: chat("Find Q3"),
      },
    });
    const result = await propose({
      sessionIds: ["plain", "missing", "untraced", "s2"],
    });
    expect(
      result.skipped.map(({ sessionId, reason }) => [sessionId, reason])
    ).toEqual([
      ["missing", "session_unreadable"],
      ["untraced", "no_trace"],
    ]);
    expect(
      result.cases.map((proposed) => [
        proposed.type,
        proposed.evidence.sessionId,
      ])
    ).toEqual([
      ["session", "plain"],
      ["passing", "s2"],
    ]);
    const [session, goal] = result.cases;
    // A session with no goal is the case propose_eval_case returns, with its source.
    expect(session!.case.steps.map((step) => step.kind)).toEqual([
      "prompt",
      "assert",
    ]);
    expect(session!.case).not.toHaveProperty("failOnToolError");
    expect(session!.case.source).toEqual({ chatSessionId: "plain" });
    expect(session!.notes).toEqual([]);
    expect(goal!.case.failOnToolError).toBe(false);
  });

  it("skips a listed swarm session with no pass or fail yet", async () => {
    const { propose } = setup({
      rows: [row("s2", { verdict: { verdict: "notEstablished" } })],
    });
    const result = await propose({ sessionIds: ["s2"] });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        sessionId: "s2",
        reason: "verdict_not_decided",
      }),
    ]);
  });

  it("names exactly one input", async () => {
    const { propose } = setup();
    await expect(propose({})).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(
      propose({ goalRunId: RUN, sessionIds: ["s2"] })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      propose({ goalRunId: RUN, cursor: "not-a-cursor" })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("page size", () => {
  const big = (prompt: string) =>
    chat(prompt, {
      goalRunId: null,
      messages: transcript(`${prompt} ${"x".repeat(7_000)}`),
    });

  it("stops before the case that would pass the budget, with the cursor at it", async () => {
    const chats = { a: big("a"), b: big("b"), c: big("c") };
    const { propose } = setup({ chats });
    const first = await propose({ sessionIds: ["a", "b", "c"] });
    expect(first.cases.map((proposed) => proposed.evidence.sessionId)).toEqual([
      "a",
      "b",
    ]);
    expect(JSON.stringify(first, null, 2).length).toBeLessThanOrEqual(
      PROPOSE_EVAL_CASES_SIZE_BUDGET
    );
    const rest = await propose({
      sessionIds: ["a", "b", "c"],
      cursor: first.nextCursor,
    });
    expect(rest.cases.map((proposed) => proposed.evidence.sessionId)).toEqual([
      "c",
    ]);
    expect(rest).not.toHaveProperty("nextCursor");
  });

  it("returns a case over the budget alone, with a note", async () => {
    const chats = {
      huge: chat("huge", {
        goalRunId: null,
        messages: transcript(`huge ${"x".repeat(25_000)}`),
      }),
      small: chat("small", { goalRunId: null }),
    };
    const { propose } = setup({ chats });
    const result = await propose({ sessionIds: ["huge", "small"] });
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0]!.notes[0]!.code).toBe("case_over_size_budget");
    expect(
      (
        await propose({
          sessionIds: ["huge", "small"],
          cursor: result.nextCursor,
        })
      ).cases[0]!.evidence.sessionId
    ).toBe("small");
  });

  it("prints the cursor and the skips before the cases, and each case's notes before its body", async () => {
    const chats = { a: big("a"), b: big("b"), c: big("c") };
    const { propose } = setup({ chats });
    const result = await propose({ sessionIds: ["missing", "a", "b", "c"] });
    expect(Object.keys(result)).toEqual([
      "project",
      "nextCursor",
      "skipped",
      "cases",
    ]);
    expect(Object.keys(result.cases[0]!).indexOf("notes")).toBeLessThan(
      Object.keys(result.cases[0]!).indexOf("case")
    );
  });
});

describe("saving a proposed goal case", () => {
  it("passes one body unchanged to create_eval_cases and create_eval_suite, failOnToolError and source included", async () => {
    const { client, propose, requests } = setup({
      run: {
        frozenGoal: {
          goal: GOAL_TEXT,
          rubric: [
            { id: "r2", predicate: { type: "noDestructiveToolCalled" } },
          ],
        },
      },
    });
    const body = (await propose({ goalRunId: RUN })).cases[0]!.case;
    await createEvalCasesOperation.execute(
      createEvalCasesOperation.inputSchema.parse({
        suite: "suite-1",
        cases: [body],
      }),
      { client }
    );
    await createEvalSuiteOperation.execute(
      createEvalSuiteOperation.inputSchema.parse({
        name: "From a run",
        servers: ["notes"],
        model: "anthropic/claude-haiku-4.5",
        cases: [body],
      }),
      { client }
    );
    const batch = requests.find((request) =>
      request.path.endsWith("/cases/batch")
    )!.body.cases[0];
    const suite = requests.find(
      (request) =>
        request.method === "POST" && request.path.endsWith("/eval-suites")
    )!.body.tests[0];
    for (const sent of [batch, suite]) {
      expect(sent.failOnToolError).toBe(false);
      expect(sent.source).toEqual({ chatSessionId: "s2" });
      expect(sent.expectedOutput).toBe(GOAL_TEXT);
      // The suite route still names checks by their older wire name.
      expect(sent.checks ?? sent.predicates).toEqual({
        mode: "extend",
        list: [{ type: "noDestructiveToolCalled" }],
      });
    }
  });
});
