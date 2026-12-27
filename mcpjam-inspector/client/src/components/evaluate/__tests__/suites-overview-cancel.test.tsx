import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { EvalSuite, EvalSuiteRun } from "../../evals/types";

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: () => "light",
}));

import { SuitesOverview } from "../suites-overview";

const suite = {
  _id: "suite",
  createdBy: "user",
  name: "Items",
  description: "",
  configRevision: "1",
  environment: { servers: ["items"] },
  createdAt: 1,
  updatedAt: 1,
} as EvalSuite;

const run = (_id: string, runGroupId: string, status: string) =>
  ({
    _id,
    suiteId: "suite",
    createdBy: "user",
    runNumber: 1,
    configRevision: "1",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status,
    runGroupId,
    createdAt: 1,
  }) as unknown as EvalSuiteRun;

test.each([
  ["still running", "running", ["chatgpt", "claude"]],
  ["already finished", "completed", ["chatgpt"]],
])(
  "Cancel in the suites list stops every run of that launch, and no other, with the newest one %s",
  (_name, status, stopped) => {
    const latest = run("claude", "launch", status);
    const onCancelRun = vi.fn();
    render(
      <SuitesOverview
        overview={[
          {
            suite,
            latestRun: latest,
            recentRuns: [
              latest,
              run("chatgpt", "launch", "running"),
              run("codex", "launch", "completed"),
              run("earlier", "another launch", "running"),
            ],
            passRateTrend: [],
            totals: { passed: 0, failed: 0, runs: 4 },
          },
        ]}
        onSelectSuite={vi.fn()}
        onRerun={vi.fn()}
        onCancelRun={onCancelRun}
      />,
    );
    fireEvent.click(screen.getByTestId("evals-suites-overview-cancel"));
    expect(onCancelRun.mock.calls.flat(2).sort()).toEqual(stopped);
  },
);
