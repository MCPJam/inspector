/** What each report step means on screen: status, section states and the step list. */
import { describe, expect, it } from "vitest";
import type { ReportPeople, ReportStep } from "../report-api";
import {
  reachedStep,
  reportStatus,
  reportStatusDetail,
  reportStepRows,
  sectionState,
} from "../report-status";
import { AT, INVENTORY, MEMBERS, after, at, view } from "./report-fixtures";

const names = new Map(
  MEMBERS.map((member) => [member.userId, member.user.name]),
);
const people: ReportPeople = {
  you: "user_ada",
  nameOf: (userId) => (userId ? names.get(userId) : undefined),
};
const NOW = after(3600);

describe("reportStatus", () => {
  it.each<[ReportStep, string]>([
    ["coverage", "Searching"],
    ["inventory_review", "Needs review"],
    ["generation", "Drafting goals"],
    ["goals_review", "Needs review"],
    ["launching", "Starting runs"],
    ["running", "Running"],
    ["drafting", "Drafting"],
    ["report_review", "Needs review"],
    ["published", "Published"],
    ["failed", "Failed"],
    ["cancelled", "Cancelled"],
  ])("labels %s as %s", (step, label) => {
    expect(reportStatus({ step }).label).toBe(label);
  });

  it("says a launch failed, from the report or from the list", () => {
    expect(reportStatus(at.launching("No credits left.")).label).toBe(
      "Launch failed",
    );
    expect(
      reportStatus({ step: "launching", launchError: "No credits left." }),
    ).toEqual({
      label: "Launch failed",
      tone: "danger",
    });
  });

  it("names the checkpoint, or what the step is doing", () => {
    expect(reportStatusDetail({ step: "inventory_review" })).toBe(
      "Checkpoint 1 of 3",
    );
    expect(reportStatusDetail({ step: "report_review" })).toBe(
      "Checkpoint 3 of 3",
    );
    expect(reportStatusDetail({ step: "coverage" })).toBe("Coverage search");
    expect(reportStatusDetail({ step: "running" })).toBeUndefined();
  });
});

describe("sectionState", () => {
  it("puts the section being written or reviewed on the page", () => {
    expect(sectionState("coverage", 6)).toEqual({
      label: "Writing",
      tone: "active",
      onPage: true,
    });
    expect(sectionState("coverage", 1)).toMatchObject({
      label: "Waiting",
      onPage: false,
    });
    expect(sectionState("generation", 6)).toEqual({
      label: "Written",
      tone: "done",
      onPage: true,
    });
    expect(sectionState("goals_review", 6)).toMatchObject({
      label: "Written",
      onPage: false,
    });
    expect(sectionState("goals_review", 7)).toEqual({
      label: "In review",
      tone: "active",
      onPage: true,
    });
  });

  it("links the run sections the runs view draws while the runs go", () => {
    expect(sectionState("running", 2)).toEqual({
      label: "Writing",
      tone: "active",
      onPage: true,
    });
    expect(sectionState("running", 3)).toMatchObject({ onPage: false });
    expect(sectionState("drafting", 1)).toEqual({
      label: "Writing",
      tone: "active",
      onPage: false,
    });
    expect(sectionState("drafting", 8)).toEqual({
      label: "Written",
      tone: "done",
      onPage: true,
    });
    expect(sectionState("drafting", 6)).toMatchObject({ onPage: false });
  });

  it("links every section once the document is on the page", () => {
    expect(sectionState("report_review", 3)).toEqual({
      label: "Draft",
      tone: "done",
      onPage: true,
    });
    expect(sectionState("published", 11)).toEqual({
      label: "",
      tone: "done",
      onPage: true,
    });
  });

  it("keeps what a stopped report wrote and marks the rest not written", () => {
    expect(sectionState("failed", 6, "goals_review")).toEqual({
      label: "Written",
      tone: "done",
      onPage: false,
    });
    expect(sectionState("cancelled", 7, "goals_review")).toEqual({
      label: "Not written",
      tone: "waiting",
      onPage: false,
    });
  });
});

describe("reachedStep", () => {
  it("reads where a stopped report was", () => {
    expect(
      reachedStep(
        view({
          step: "failed",
          failure: { step: "generation", reason: "x", at: AT },
        }),
      ),
    ).toBe("generation");
    expect(
      reachedStep(
        view({
          step: "cancelled",
          cancellation: {
            step: "goals_review",
            cancelledBy: "user_ada",
            cancelledAt: AT,
          },
        }),
      ),
    ).toBe("goals_review");
    expect(
      reachedStep(
        view({
          step: "failed",
          history: [
            { step: "coverage", at: AT },
            { step: "inventory_review", at: AT },
            { step: "failed", at: AT },
          ],
        }),
      ),
    ).toBe("inventory_review");
    expect(reachedStep(at.goalsReview())).toBe("goals_review");
  });
});

describe("reportStepRows", () => {
  const byTitle = (rows: ReturnType<typeof reportStepRows>) =>
    Object.fromEntries(rows.map((row) => [row.title, row]));

  it("counts pages while the search runs", () => {
    const rows = byTitle(reportStepRows(at.coverage(), people, NOW));
    expect(rows["Search the product's website"]).toEqual({
      title: "Search the product's website",
      state: "current",
      meta: "Started 15:00. 2 pages read so far.",
    });
    expect(rows["Checkpoint 1: inventory"]).toMatchObject({
      state: "upcoming",
      meta: undefined,
    });
  });

  it("names who approved each checkpoint and what waits for review", () => {
    const rows = byTitle(reportStepRows(at.goalsReview(), people, NOW));
    // Not every link was read, so its step is done with problems.
    expect(rows["Search the product's website"]).toMatchObject({
      state: "warning",
      meta: "15:00. Read 2 of 3 pages.",
    });
    expect(rows["Checkpoint 1: inventory"]).toMatchObject({
      state: "done",
      meta: "Approved by Ben Ortiz, 15:02",
    });
    expect(rows["Checkpoint 2: personas and goals"]).toMatchObject({
      state: "current",
      meta: "Waiting for your review",
    });
    expect(rows.Publish.state).toBe("upcoming");
  });

  it("marks a failed launch on the runs step", () => {
    const rows = byTitle(
      reportStepRows(at.launching("No credits left."), people, NOW),
    );
    expect(rows["Swarm and conformance runs"]).toMatchObject({
      state: "failed",
      meta: "Check the launch details, then try starting the runs again.",
    });
    expect(rows["Checkpoint 2: personas and goals"].meta).toBe(
      "Approved by Ada Park, 15:10",
    );
  });

  it("shows a failed step with its reason, and a cancelled one as not done", () => {
    const failed = byTitle(
      reportStepRows(
        view({
          step: "failed",
          failure: {
            step: "generation",
            reason: "Drafting failed after 3 tries.",
            at: AT,
          },
          inventory: { ...INVENTORY, outcome: "complete" },
        }),
        people,
        NOW,
      ),
    );
    expect(failed["Draft personas and goals"]).toMatchObject({
      state: "failed",
      meta: "Drafting failed after 3 tries.",
    });
    expect(failed["Search the product's website"].state).toBe("done");

    const cancelled = byTitle(
      reportStepRows(
        view({
          step: "cancelled",
          cancellation: {
            step: "inventory_review",
            cancelledBy: "user_ben",
            cancelledAt: AT,
          },
        }),
        people,
        NOW,
      ),
    );
    expect(cancelled["Checkpoint 1: inventory"].state).toBe("upcoming");
    expect(cancelled["Search the product's website"].state).toBe("done");
  });

  it("marks every step done once published", () => {
    const rows = reportStepRows(at.later("published"), people, NOW);
    expect(
      rows.every((row) => row.state === "done" || row.state === "warning"),
    ).toBe(true);
    expect(rows[rows.length - 1]).toMatchObject({
      title: "Publish",
      state: "done",
    });
  });
});
