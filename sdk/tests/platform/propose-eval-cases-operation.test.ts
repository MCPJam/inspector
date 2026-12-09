import { describe, expect, it } from "vitest";
import {
  chat,
  GOAL_TEXT,
  JUDGE_NOTE,
  row,
  RUN,
  setup,
  transcript,
} from "../fixtures/propose-eval-cases.js";

describe("propose_eval_cases for a goal run", () => {
  it("proposes the goal's case from the replayable pass with the fewest tool calls", async () => {
    const { propose } = setup();
    const result = await propose({ goalRunId: RUN });
    expect(result.skipped).toEqual([]);
    expect(result).not.toHaveProperty("nextCursor");
    const [proposed] = result.cases;
    expect(proposed!.type).toBe("passing");
    expect(proposed!.goal).toEqual({
      goalId: "goal-1",
      goalRunId: RUN,
      name: "Q3 lookup",
      changedSinceRun: false,
    });
    expect(proposed!.evidence).toEqual({
      sessionId: "s2",
      hostId: "host-claude",
      clientName: "Claude",
      verdict: "passed",
      toolCalls: 1,
      frozenReady: true,
    });
    expect(proposed!.notes.map((note) => note.code)).toEqual([
      "judge_advisory",
      "forbidden_write_checks_need_rubric",
    ]);
    expect(proposed!.case).toMatchObject({
      title: "Find Q3",
      expectedOutput: `${GOAL_TEXT}\n\n${JUDGE_NOTE}`,
      failOnToolError: false,
      source: { chatSessionId: "s2" },
    });
    expect(proposed!.case.steps.map((step) => step.kind)).toEqual(["prompt"]);
    expect(
      proposed!.proposals.map((proposal) => proposal.assertion.type)
    ).toEqual(["toolCalledWith"]);
    expect(proposed!.provenance).toEqual({
      swarmRunId: "swarm-run-1",
      goalRunId: RUN,
      goalId: "goal-1",
      sources: [{ url: "https://docs.example.com/notes" }],
    });
    // A repeat call makes the same choice.
    expect(
      (await propose({ goalRunId: RUN })).cases[0]!.evidence.sessionId
    ).toBe("s2");
  });

  it("tries the next pass when the first can't be replayed, and carries the rubric's forbidden-write checks", async () => {
    const { propose } = setup({
      run: {
        frozenGoal: {
          goal: GOAL_TEXT,
          rubric: [
            {
              id: "r1",
              predicate: { type: "toolNeverCalled", toolName: "delete_note" },
            },
          ],
        },
      },
      chats: {
        s1: chat("Find Q3 with many calls"),
        s2: chat("Find Q3", {
          messages: transcript("Find Q3", { truncated: true }),
        }),
      },
    });
    const result = await propose({
      goalRunId: RUN,
      includeRouteAssertions: true,
    });
    const [proposed] = result.cases;
    expect(proposed!.evidence.sessionId).toBe("s1");
    expect(proposed!.case.checks).toEqual({
      mode: "extend",
      list: [{ type: "toolNeverCalled", toolName: "delete_note" }],
    });
    expect(proposed!.case.expectedOutput).toBe(GOAL_TEXT);
    expect(proposed!.case.steps.map((step) => step.kind)).toEqual([
      "prompt",
      "assert",
    ]);
    expect(proposed!.goal!.changedSinceRun).toBe(true);
  });

  it("says the goal changed since the run, and keeps the run's text", async () => {
    const { propose } = setup({ goalText: "Find the note named Q4" });
    const [proposed] = (await propose({ goalRunId: RUN })).cases;
    expect(proposed!.goal!.changedSinceRun).toBe(true);
    expect(proposed!.case.expectedOutput).toContain(GOAL_TEXT);
  });

  it("refuses a run that is still going", async () => {
    const { propose } = setup({ run: { status: "running" } });
    await expect(propose({ goalRunId: RUN })).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "run_not_finished" },
    });
    const graded = setup({
      run: {
        verdictSummary: { status: "pending", pendingSessions: 1, updatedAt: 1 },
      },
    });
    await expect(graded.propose({ goalRunId: RUN })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses with UNSUPPORTED when the run read has no frozen goal", async () => {
    const { propose } = setup({ run: { frozenGoal: undefined } });
    await expect(propose({ goalRunId: RUN })).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
  });

  it("skips a goal with no finished session, or with no pass", async () => {
    const none = setup({ rows: [row("s1", { outcome: "failed" })] });
    expect((await none.propose({ goalRunId: RUN })).skipped).toEqual([
      expect.objectContaining({
        goalId: "goal-1",
        goalRunId: RUN,
        reason: "no_finished_session",
      }),
    ]);
    const failed = setup({
      rows: [row("s1", { verdict: { verdict: "failed" } })],
    });
    const result = await failed.propose({ goalRunId: RUN });
    expect(result.cases).toEqual([]);
    expect(result.skipped[0]).toMatchObject({ reason: "no_replayable_pass" });
  });

  it("skips a pass it can't read as one candidate and tries the next", async () => {
    const { propose } = setup({
      chats: { s1: chat("Find Q3 with many calls") },
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.cases[0]!.evidence.sessionId).toBe("s1");
    expect(result.skipped).toEqual([]);
  });

  it("waits out a throttled read, then reads the same session", async () => {
    const { propose, requests } = setup({
      throttle: { sessionId: "s2", retryAfter: "0.05", times: 1 },
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.cases[0]!.evidence.sessionId).toBe("s2");
    expect(result.skipped).toEqual([]);
    expect(
      requests.filter((request) => request.path.startsWith("/chat-sessions/s1"))
    ).toEqual([]);
  });

  it("ends the page at a throttled read it can't wait for, with the cursor at that goal and nothing skipped", async () => {
    const { propose } = setup({
      throttle: { sessionId: "s2", retryAfter: "60", times: 1 },
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.cases).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.nextCursor).toEqual(expect.any(String));
    // The cursor points back at the goal: the next call proposes it.
    const again = setup();
    expect(
      (await again.propose({ goalRunId: RUN, cursor: result.nextCursor })).cases
    ).toHaveLength(1);
  });
});
