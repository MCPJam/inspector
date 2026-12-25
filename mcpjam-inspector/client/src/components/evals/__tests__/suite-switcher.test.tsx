import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SuiteSwitcher } from "../suite-switcher";

function makeEntry(
  suiteId: string,
  name: string,
  source: "ui" | "sdk" = "ui",
) {
  return {
    suite: {
      _id: suiteId,
      createdBy: "user-1",
      name,
      description: "",
      configRevision: "rev-1",
      environment: { servers: ["server-a"] },
      createdAt: 1,
      updatedAt: 1,
      source,
      tags: [],
    },
    latestRun: null,
    recentRuns: [],
    passRateTrend: [],
    totals: { passed: 1, failed: 0, runs: 1 },
  };
}

describe("SuiteSwitcher", () => {
  it("opens the suite picker from the Suites trigger", async () => {
    const user = userEvent.setup();
    render(
      <SuiteSwitcher
        suites={[makeEntry("suite-a", "amazon"), makeEntry("suite-b", "other")]}
        currentSuiteId="suite-a"
        onSelectSuite={vi.fn()}
        onCreateSuite={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: /Switch suite \(current: amazon\)/,
      }),
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /other/ })).toBeInTheDocument();
  });

  it("selects another suite from the picker", async () => {
    const user = userEvent.setup();
    const onSelectSuite = vi.fn();

    render(
      <SuiteSwitcher
        suites={[makeEntry("suite-a", "amazon"), makeEntry("suite-b", "other")]}
        currentSuiteId="suite-a"
        onSelectSuite={onSelectSuite}
        onCreateSuite={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: /Switch suite \(current: amazon\)/,
      }),
    );
    await user.click(screen.getByRole("button", { name: /other/ }));

    expect(onSelectSuite).toHaveBeenCalledWith("suite-b");
  });

  it("badges CI-created suites and still offers their delete action", async () => {
    // The badge says where the configuration lives. Deleting does not edit
    // that configuration, so the badge is not a reason to withhold the only
    // way to remove a row the SDK re-mints on every `suiteName` change.
    const user = userEvent.setup();

    render(
      <SuiteSwitcher
        suites={[
          makeEntry("suite-a", "amazon"),
          makeEntry("suite-ci", "nightly", "sdk"),
        ]}
        currentSuiteId="suite-a"
        onSelectSuite={vi.fn()}
        onCreateSuite={vi.fn()}
        onDeleteSuite={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: /Switch suite \(current: amazon\)/,
      }),
    );

    expect(screen.getByText("Code")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete suite amazon" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete suite nightly" }),
    ).toBeInTheDocument();
  });

  it("offers delete for ui suites that CI has reported into", async () => {
    const user = userEvent.setup();
    const mixedEntry = makeEntry("suite-mixed", "mixed");
    (mixedEntry.suite as { lastSdkRunAt?: number }).lastSdkRunAt = 123;

    render(
      <SuiteSwitcher
        suites={[makeEntry("suite-a", "amazon"), mixedEntry]}
        currentSuiteId="suite-a"
        onSelectSuite={vi.fn()}
        onCreateSuite={vi.fn()}
        onDeleteSuite={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: /Switch suite \(current: amazon\)/,
      }),
    );

    expect(
      screen.getByRole("button", { name: "Delete suite amazon" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete suite mixed" }),
    ).toBeInTheDocument();
  });

  it("offers delete per SUITE, not per caller", async () => {
    // A plain member may delete the suites they created and no others, so the
    // affordance has to be decided row by row. One list, two answers.
    const user = userEvent.setup();
    const theirs = makeEntry("suite-b", "theirs");
    theirs.suite.createdBy = "user-2";

    render(
      <SuiteSwitcher
        suites={[makeEntry("suite-a", "mine"), theirs]}
        currentSuiteId="suite-a"
        onSelectSuite={vi.fn()}
        onCreateSuite={vi.fn()}
        onDeleteSuite={vi.fn()}
        canDeleteSuite={(suite) => suite.createdBy === "user-1"}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: /Switch suite \(current: mine\)/,
      }),
    );

    expect(
      screen.getByRole("button", { name: "Delete suite mine" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete suite theirs" }),
    ).not.toBeInTheDocument();
  });
});
