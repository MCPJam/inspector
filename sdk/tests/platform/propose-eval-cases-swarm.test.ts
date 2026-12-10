import { describe, expect, it, vi } from "vitest";
import {
  fillPage,
  PageEnd,
  writeCursor,
  type ProposedOutcome,
} from "../../src/platform/propose-eval-cases-page.js";
import { RUN, setup } from "../fixtures/propose-eval-cases.js";

const SWARM = "swarm-run-1";

/** Goal runs listed out of order: the oldest is proposed first. */
const runs = [
  { runId: "run-b", goalId: "goal-b", createdAt: 20 },
  { runId: "run-a", goalId: "goal-a", createdAt: 10 },
  { runId: "run-d", goalId: "goal-d", createdAt: 40 },
  { runId: "run-c", goalId: "goal-c", createdAt: 30 },
];

const goalsOf = (result: { cases: Array<{ goal?: { goalRunId: string } }> }) =>
  result.cases.map((proposed) => proposed.goal?.goalRunId);

describe("propose_eval_cases for a swarm run", () => {
  it("returns one goal a page with limit 1, oldest goal run first, each goal once", async () => {
    const { propose } = setup({
      swarm: {
        settled: true,
        runs: runs.filter((run) => run.runId !== "run-d"),
      },
    });
    const pages = [];
    let cursor: string | undefined;
    do {
      const page = await propose({ swarmRunId: SWARM, limit: 1, cursor });
      pages.push(goalsOf(page));
      cursor = page.nextCursor;
    } while (cursor && pages.length < 5);
    expect(pages).toEqual([["run-a"], ["run-b"], ["run-c"]]);
  });

  it("takes three goals a page by default and reads none past them", async () => {
    const { propose, requests } = setup({ swarm: { settled: true, runs } });
    const first = await propose({ swarmRunId: SWARM });
    expect(goalsOf(first)).toEqual(["run-a", "run-b", "run-c"]);
    expect(first.cases[0]!.provenance).toMatchObject({
      swarmRunId: SWARM,
      goalRunId: "run-a",
      goalId: "goal-a",
    });
    expect(
      requests.some((request) => request.path.includes("/goal-runs/run-d"))
    ).toBe(false);
    const rest = await propose({ swarmRunId: SWARM, cursor: first.nextCursor });
    expect(goalsOf(rest)).toEqual(["run-d"]);
    expect(rest).not.toHaveProperty("nextCursor");
  });

  it("refuses a swarm run that hasn't settled", async () => {
    const { propose, requests } = setup({ swarm: { settled: false, runs } });
    await expect(propose({ swarmRunId: SWARM })).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "run_not_finished" },
    });
    expect(
      requests.some((request) => request.path.includes("/goal-runs/"))
    ).toBe(false);
  });

  it("takes a swarm run alone", async () => {
    const { propose } = setup({ swarm: { settled: true, runs } });
    await expect(
      propose({ swarmRunId: SWARM, goalRunId: RUN })
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("starts no goal past a page that ends", async () => {
    let release = () => {};
    const units = [
      vi.fn(() => Promise.reject(new PageEnd())),
      vi.fn(
        () =>
          new Promise<ProposedOutcome>((resolve) => {
            release = () =>
              resolve({
                skip: {
                  goalRunId: "run-b",
                  reason: "no_finished_session",
                  message: "",
                },
              });
          })
      ),
      vi.fn(async (): Promise<ProposedOutcome> => ({
        skip: {
          goalRunId: "run-c",
          reason: "no_finished_session",
          message: "",
        },
      })),
    ];
    const page = await fillPage(
      { id: "proj-1", name: "Notes" } as never,
      units,
      {}
    );
    release();
    expect(page.nextCursor).toBe(writeCursor(0));
    expect(units[2]).not.toHaveBeenCalled();
  });

  it("returns an empty page for a swarm run with no goal runs, from the first cursor", async () => {
    const { propose } = setup({ swarm: { settled: true, runs: [] } });
    const result = await propose({ swarmRunId: SWARM, cursor: writeCursor(0) });
    expect(result.cases).toEqual([]);
    expect(result).not.toHaveProperty("nextCursor");
  });
});
