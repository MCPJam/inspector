import { describe, expect, it } from "vitest";
import { failedOnEveryClient } from "../../src/contract/run-cases.js";
import {
  chat,
  GOAL_TEXT,
  row,
  RUN,
  setup,
  transcript,
} from "../fixtures/propose-eval-cases.js";

const failed = { verdict: { verdict: "failed" } };
const claude = { hostId: "host-claude" };
const gpt = { hostId: "host-gpt" };
const finished = (
  chatSessionId: string,
  hostId: string,
  verdict = "failed"
) => ({ chatSessionId, hostId, verdict: { verdict } });

describe("failedOnEveryClient", () => {
  it("holds when every target has a finished session and each one failed", () => {
    expect(
      failedOnEveryClient({ targets: [claude, gpt] }, [
        finished("a", "host-claude"),
        finished("b", "host-gpt"),
      ])
    ).toBe(true);
  });

  it("fails when a target has no finished session", () => {
    expect(
      failedOnEveryClient({ targets: [claude, gpt] }, [
        finished("a", "host-claude"),
      ])
    ).toBe(false);
  });

  it("fails when a target's session is inconclusive", () => {
    expect(
      failedOnEveryClient({ targets: [claude, gpt] }, [
        finished("a", "host-claude"),
        finished("b", "host-gpt", "inconclusive"),
      ])
    ).toBe(false);
  });

  it("tells two targets on one host apart by the attempts", () => {
    const targets = [
      { hostId: "host-claude", targetId: "t1" },
      { hostId: "host-claude", targetId: "t2" },
    ];
    const attempt = (chatSessionId: string, targetId: string) => ({
      chatSessionId,
      hostId: "host-claude",
      targetId,
    });
    const sessions = [
      finished("a", "host-claude"),
      finished("b", "host-claude"),
    ];
    expect(
      failedOnEveryClient(
        { targets, attempts: [attempt("a", "t1"), attempt("b", "t2")] },
        sessions
      )
    ).toBe(true);
    expect(
      failedOnEveryClient(
        { targets, attempts: [attempt("a", "t1"), attempt("b", "t1")] },
        sessions
      )
    ).toBe(false);
  });

  it("counts no target for a failed session with no host and no attempt", () => {
    expect(
      failedOnEveryClient({ targets: [claude], attempts: [] }, [
        { chatSessionId: "a", verdict: { verdict: "failed" } },
      ])
    ).toBe(false);
  });

  it("matches a target with no targetId to the attempts that name its host target", () => {
    const attempts = [
      {
        chatSessionId: "a",
        hostId: "host-claude",
        targetId: "host:host-claude",
      },
      { chatSessionId: "b", hostId: "host-gpt", targetId: "host:host-gpt" },
    ];
    expect(
      failedOnEveryClient({ targets: [claude, gpt], attempts }, [
        finished("a", "host-claude"),
        finished("b", "host-gpt"),
      ])
    ).toBe(true);
  });
});

describe("propose_eval_cases for a goal that failed", () => {
  const twoClients = {
    targets: [
      { hostId: "host-claude", hostName: "Claude" },
      { hostId: "host-gpt", hostName: "ChatGPT" },
    ],
  };

  it("proposes a failing case from the replayable failure with the fewest tool calls", async () => {
    const { propose } = setup({
      run: twoClients,
      rows: [
        row("s1", { ...failed, toolCallCount: 9 }),
        row("s2", { ...failed, hostId: "host-gpt", toolCallCount: 1 }),
      ],
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.skipped).toEqual([]);
    const [proposed] = result.cases;
    expect(proposed!.type).toBe("failing");
    expect(proposed!.evidence).toMatchObject({
      sessionId: "s2",
      clientName: "ChatGPT",
      verdict: "failed",
    });
    expect(proposed!.case.expectedOutput).toContain(GOAL_TEXT);
    expect(proposed!.notes.map((note) => note.code)).toContain(
      "judge_advisory"
    );
  });

  it("says to regrade when a client has no finished session", async () => {
    const { propose } = setup({
      run: twoClients,
      rows: [
        row("s1", failed),
        row("s2", { hostId: "host-gpt", outcome: "failed" }),
      ],
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.cases).toEqual([]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        goalRunId: RUN,
        reason: "not_failed_on_every_client",
        message: expect.stringContaining("request_swarm_run_judge"),
      }),
    ]);
  });

  it("skips a goal whose failures can't be replayed", async () => {
    const { propose } = setup({
      rows: [row("s2", failed)],
      chats: {
        s2: chat("Find Q3", {
          messages: transcript("Find Q3", { truncated: true }),
        }),
      },
    });
    const result = await propose({ goalRunId: RUN });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        reason: "no_usable_failure",
        message: expect.stringMatching(
          /^No failing session could be replayed\. A prompt/
        ),
      }),
    ]);
  });
});
