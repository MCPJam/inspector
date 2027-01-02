import { describe, expect, it, vi } from "vitest";
import type { CreditRecovery } from "../src/contract/credit-recovery.js";
import {
  INCOMPLETE_CASES_LIMIT,
  incompleteCasesOfIterations,
  incompleteCasesOfRun,
  isCreditBlock,
  readEvalRunIncompleteCases,
  replayLaunchResumeInstruction,
  stoppedRunResumeInstruction,
  withLaunchKey,
} from "../src/eval-credit-resume.js";
import {
  creditStopResumeFields,
  pinnedReplayInput,
  resumesOnSourceTarget,
} from "../src/platform/eval-credit-resume-fields.js";

function recovery(overrides: Partial<CreditRecovery> = {}): CreditRecovery {
  return {
    version: 1,
    reason: "allowance_exhausted",
    action: "upgrade_plan",
    actor: "caller",
    url: "https://app.mcpjam.com/billing",
    ...overrides,
  };
}

function trial(
  status: string,
  testCaseId: string,
  extra: { infraError?: { recovery?: unknown } } = {}
) {
  return {
    status,
    testCaseId,
    title: `Case ${testCaseId}`,
    ...(extra.infraError
      ? {
          infraError: {
            kind: "account_limit",
            layer: "platform",
            retryable: false,
            ...extra.infraError,
          },
        }
      : {}),
  };
}

describe("isCreditBlock", () => {
  it("treats every person-must-act step as a block", () => {
    for (const action of [
      "upgrade_plan",
      "buy_credits",
      "ask_admin",
      "raise_budget",
      "contact_support",
    ] as const) {
      expect(isCreditBlock(recovery({ action }))).toBe(true);
    }
  });

  it("never treats waiting, or no recovery, as a block", () => {
    expect(isCreditBlock(recovery({ action: "wait" }))).toBe(false);
    expect(isCreditBlock(undefined)).toBe(false);
  });
});

describe("a resume the server would refuse", () => {
  const run = { id: "run_9", suiteId: "s1" };
  const approved = (...ids: string[]) => ({
    importEligibility: {
      approvedApproximationReceipts: ids.map((testCaseId) => ({ testCaseId })),
    },
  });
  const fieldsOf = (extra: object) =>
    creditStopResumeFields(
      { listEvalRunIterations: vi.fn(async () => ({ items: [] })) as never },
      undefined,
      "p1",
      { ...run, ...extra },
      recovery()
    );

  it("withholds the call and names only the unfinished approximations", async () => {
    const fields = await fieldsOf({
      resumeSelection: { caseIds: ["a", "b"], totalCaseCount: 3 },
      ...approved("b", "done"),
    });
    expect(fields.resume).toBeUndefined();
    expect(fields.resumeWithheld).toMatchObject({
      reason: "approval_required",
      testCaseIds: ["b"],
    });
    expect(fields.incompleteCases?.cases).toHaveLength(2);
  });

  it("offers the call when every approximation finished", async () => {
    const fields = await fieldsOf({
      resumeSelection: { caseIds: ["a"], totalCaseCount: 2 },
      ...approved("done"),
    });
    expect(fields.resume).toEqual(stoppedRunResumeInstruction("p1", run));
    expect(fields.resumeWithheld).toBeUndefined();
  });

  it("asks for every approval when the server sends no selection", async () => {
    const fields = await fieldsOf(approved("a", "b"));
    expect(fields.resume).toBeUndefined();
    expect(fields.resumeWithheld).toMatchObject({ testCaseIds: ["a", "b"] });
  });

  it("withholds the call only on an explicit size refusal", async () => {
    const refused = await fieldsOf({
      resumeRefusal: { reason: "RESUME_SOURCE_TOO_LARGE" },
      ...approved("a"),
    });
    expect(refused.resume).toBeUndefined();
    expect(refused.resumeWithheld?.reason).toBe("RESUME_SOURCE_TOO_LARGE");

    // An older server omits the selection without a reason.
    const older = await fieldsOf({});
    expect(older.resume).toEqual(stoppedRunResumeInstruction("p1", run));
  });
});

describe("resume instructions", () => {
  it("resumes a stopped run on its suite, names no target, and is safe to repeat", () => {
    expect(
      stoppedRunResumeInstruction("p1", { id: "run_9", suiteId: "s1" })
    ).toEqual({
      tool: "run_eval_suite",
      arguments: {
        project: "p1",
        suite: "s1",
        resumeFromRunId: "run_9",
        idempotencyKey: "resume:run_9",
      },
    });
  });

  it("pins an allAttached replay that resolved to no target to no attachments", () => {
    expect(
      pinnedReplayInput({ suite: "Smoke", allAttached: true }, { targets: [] })
    ).toEqual({ suite: "Smoke", requireNoAttachments: true });
  });

  it("leaves a targetless resume's replay on the source run's target", () => {
    expect(
      pinnedReplayInput(
        { suite: "Smoke", resumeFromRunId: "run_1" },
        { targets: [] }
      )
    ).toEqual({ suite: "Smoke", resumeFromRunId: "run_1" });
  });

  it("pins a server override and named cases to the ids they resolved to", () => {
    expect(
      pinnedReplayInput(
        { suite: "Smoke", servers: ["Search"], cases: ["Billing smoke"] },
        { targets: [], serverIds: ["srv_1"], caseIds: ["case_a"] }
      )
    ).toEqual({
      suite: "Smoke",
      servers: ["srv_1"],
      cases: ["case_a"],
    });
  });

  it("keeps a compose recipe, whose targets the replay builds again", () => {
    const compose = { host: "h1", models: ["m1", "m2"] };
    expect(
      pinnedReplayInput(
        { suite: "Smoke", compose },
        { targets: [{ kind: "environment", id: "env_new" }] }
      )
    ).toEqual({ suite: "Smoke", compose });
  });

  it("replays a refused launch with its selectors, knobs and group key", () => {
    const instruction = replayLaunchResumeInstruction({
      projectId: "p1",
      suiteId: "s1",
      input: {
        project: "Acme",
        suite: "Smoke",
        allAttached: true,
        compose: { host: "h1", models: ["m1", "m2"] },
        iterations: 3,
        notes: undefined,
        idempotencyKey: "k",
      },
    });
    expect(instruction).toEqual({
      tool: "run_eval_suite",
      arguments: {
        project: "p1",
        suite: "s1",
        allAttached: true,
        compose: { host: "h1", models: ["m1", "m2"] },
        iterations: 3,
        idempotencyKey: "k",
      },
    });
  });

  it("replays a refused resume as the same resume, not the whole suite", () => {
    const instruction = replayLaunchResumeInstruction({
      projectId: "p1",
      suiteId: "s1",
      input: {
        project: "Acme",
        suite: "Smoke",
        resumeFromRunId: "run_9",
        idempotencyKey: "k",
      },
    });
    expect(instruction.arguments).toEqual({
      project: "p1",
      suite: "s1",
      resumeFromRunId: "run_9",
      idempotencyKey: "k",
    });
  });

  it("mints a group key only when the caller gave none", () => {
    expect(withLaunchKey({ idempotencyKey: "k" })).toEqual({
      idempotencyKey: "k",
    });
    const minted = withLaunchKey<{ idempotencyKey?: string }>({});
    expect(minted.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(withLaunchKey<{ idempotencyKey?: string }>({})).not.toEqual(minted);
  });

  it("inherits the source target only when a resume names none", () => {
    expect(resumesOnSourceTarget({ resumeFromRunId: "r" })).toBe(true);
    expect(resumesOnSourceTarget({})).toBe(false);
    expect(
      resumesOnSourceTarget({ resumeFromRunId: "r", environment: "e" })
    ).toBe(false);
    expect(
      resumesOnSourceTarget({ resumeFromRunId: "r", compose: { host: "h" } })
    ).toBe(false);
  });
});

describe("incompleteCasesOfRun", () => {
  it("lists the backend's resume selection, titled from trials", () => {
    expect(
      incompleteCasesOfRun(
        { resumeSelection: { caseIds: ["c9", "c2"], totalCaseCount: 5 } },
        [trial("completed", "c2")]
      )
    ).toEqual({
      cases: [
        { testCaseId: "c9", title: null },
        { testCaseId: "c2", title: "Case c2" },
      ],
      truncated: false,
    });
  });

  it("falls back to unfinished trials without a selection, marked partial", () => {
    expect(
      incompleteCasesOfRun({ resumeSelection: { caseIds: "bad" } }, [
        trial("skipped", "c3"),
      ])
    ).toEqual({
      cases: [{ testCaseId: "c3", title: "Case c3" }],
      truncated: true,
    });
  });

  it("never reports a legacy preview with no trials as nothing to resume", () => {
    // The resume also reruns snapshot cases that never got a trial.
    expect(incompleteCasesOfRun({}, [])).toEqual({
      cases: [],
      truncated: true,
    });
  });
});

describe("incompleteCasesOfIterations", () => {
  it("lists interrupted and skipped cases once each, never finished ones", () => {
    const result = incompleteCasesOfIterations([
      trial("completed", "c1"),
      trial("failed", "c2", { infraError: { recovery: recovery() } }),
      trial("skipped", "c3"),
      trial("skipped", "c3"),
      trial("completed", "c4"),
      trial("failed", "c5"),
    ]);
    expect(result).toEqual({
      cases: [
        { testCaseId: "c2", title: "Case c2" },
        { testCaseId: "c3", title: "Case c3" },
      ],
      truncated: false,
    });
  });

  it("caps the list and says so", () => {
    const trials = Array.from({ length: INCOMPLETE_CASES_LIMIT + 5 }, (_, i) =>
      trial("skipped", `c${i}`)
    );
    const result = incompleteCasesOfIterations(trials);
    expect(result.cases).toHaveLength(INCOMPLETE_CASES_LIMIT);
    expect(result.truncated).toBe(true);
  });

  it("reads one page and reports a partial page as truncated", async () => {
    const listEvalRunIterations = vi.fn().mockResolvedValue({
      items: [trial("skipped", "c1")],
      nextCursor: "next",
    });
    const result = await readEvalRunIncompleteCases(
      { listEvalRunIterations },
      undefined,
      "p1",
      { id: "run_1" }
    );
    expect(result).toEqual({
      cases: [{ testCaseId: "c1", title: "Case c1" }],
      truncated: true,
    });
  });

  it("rethrows when the caller cancelled the read", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = new DOMException("Aborted", "AbortError");
    const listEvalRunIterations = vi.fn().mockRejectedValue(aborted);
    await expect(
      readEvalRunIncompleteCases(
        { listEvalRunIterations },
        controller.signal,
        "p1",
        { id: "run_1", resumeSelection: { caseIds: ["c1"], totalCaseCount: 1 } }
      )
    ).rejects.toBe(aborted);
  });

  it("gives nothing when the read fails", async () => {
    const listEvalRunIterations = vi.fn().mockRejectedValue(new Error("down"));
    expect(
      await readEvalRunIncompleteCases(
        { listEvalRunIterations },
        undefined,
        "p1",
        { id: "run_1" }
      )
    ).toBeUndefined();
  });
});

describe("creditStopResumeFields (get_eval_run)", () => {
  const run = { id: "run_9", suiteId: "s1" };

  it("adds the resume call and the unfinished cases for a block", async () => {
    const listEvalRunIterations = vi.fn().mockResolvedValue({
      items: [trial("completed", "c1"), trial("skipped", "c2")],
    });
    expect(
      await creditStopResumeFields(
        { listEvalRunIterations },
        undefined,
        "p1",
        run,
        recovery()
      )
    ).toEqual({
      resume: stoppedRunResumeInstruction("p1", run),
      incompleteCases: {
        cases: [{ testCaseId: "c2", title: "Case c2" }],
        truncated: true,
      },
    });
  });

  it("offers no resume call when the backend's selection is empty", async () => {
    const listEvalRunIterations = vi.fn();
    expect(
      await creditStopResumeFields(
        { listEvalRunIterations },
        undefined,
        "p1",
        { ...run, resumeSelection: { caseIds: [], totalCaseCount: 4 } },
        recovery()
      )
    ).toEqual({ incompleteCases: { cases: [], truncated: false } });
    expect(listEvalRunIterations).not.toHaveBeenCalled();
  });

  it("adds nothing, and reads nothing, for a wait or no recovery", async () => {
    const listEvalRunIterations = vi.fn();
    for (const value of [recovery({ action: "wait" }), undefined]) {
      expect(
        await creditStopResumeFields(
          { listEvalRunIterations },
          undefined,
          "p1",
          run,
          value
        )
      ).toEqual({});
    }
    expect(listEvalRunIterations).not.toHaveBeenCalled();
  });
});
