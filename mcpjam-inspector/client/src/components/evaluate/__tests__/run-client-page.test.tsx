import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EvalSuiteRunListItem } from "../../evals/types";
import {
  ComparedRunsClientPageNote,
  RunClientPageFacts,
  RunClientPageSinceNote,
  type ClientPages,
} from "../run-client-page";

function makeRun(
  id: string,
  overrides: Partial<EvalSuiteRunListItem> = {},
): EvalSuiteRunListItem {
  return {
    _id: id,
    suiteId: "suite-1",
    createdBy: "u1",
    runNumber: 12,
    configRevision: "1",
    configSnapshot: { tests: [], environment: { servers: [] } },
    status: "completed",
    result: "passed",
    createdAt: 1_700_000_000_000,
    source: "ui",
    namedHostId: "h-claude",
    ...overrides,
  } as EvalSuiteRunListItem;
}

const hostNamesById = new Map<string, string | null>([
  ["h-claude", "Claude"],
  ["h-codex", "Codex"],
]);

const pages = (entries: Array<[string, string | null]>): ClientPages =>
  new Map(entries);

describe("RunClientPageFacts", () => {
  it("labels a run with the client page it recorded, and explains the label", async () => {
    render(
      <RunClientPageFacts
        targets={[makeRun("run-a")]}
        clientPages={pages([["run-a", "1"]])}
        hostNamesById={hostNamesById}
      />,
    );
    expect(screen.getByText("Client page v1")).toBeVisible();
    await userEvent.setup().tab();
    expect(
      await screen.findAllByText(
        "The client page agents used in this run. Compare it with runs on the same page.",
      ),
    ).not.toHaveLength(0);
  });

  it("shows nothing for a run with no record, so today's page reads as before", () => {
    const { container } = render(
      <RunClientPageFacts
        targets={[makeRun("run-a")]}
        clientPages={pages([["run-a", null]])}
        hostNamesById={hostNamesById}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("names the clients on the page when a launch mixes pages", () => {
    render(
      <RunClientPageFacts
        targets={[
          makeRun("run-a"),
          makeRun("run-b", { namedHostId: "h-codex" }),
        ]}
        clientPages={pages([
          ["run-a", "1"],
          ["run-b", null],
        ])}
        hostNamesById={hostNamesById}
      />,
    );
    expect(screen.getByText("Client page v1 on Claude")).toBeVisible();
  });

  it("waits for every run of the launch rather than labelling part of it", () => {
    const { container } = render(
      <RunClientPageFacts
        targets={[makeRun("run-a"), makeRun("run-b")]}
        clientPages={pages([["run-a", "1"]])}
        hostNamesById={hostNamesById}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ComparedRunsClientPageNote", () => {
  it("names both pages beside a comparison across a switch (V26)", () => {
    render(
      <ComparedRunsClientPageNote
        baseRunId="base"
        compareRunId="compare"
        clientPages={pages([
          ["base", null],
          ["compare", "1"],
        ])}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "The base run used the original page and the compared run used client page v1. Some of these changes can come from the page.",
    );
  });

  it("says nothing new for two runs on the same page", () => {
    const { container, rerender } = render(
      <ComparedRunsClientPageNote
        baseRunId="base"
        compareRunId="compare"
        clientPages={pages([
          ["base", "1"],
          ["compare", "1"],
        ])}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ComparedRunsClientPageNote
        baseRunId="base"
        compareRunId="compare"
        clientPages={pages([
          ["base", null],
          ["compare", null],
        ])}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says nothing until both runs' records are held", () => {
    const { container } = render(
      <ComparedRunsClientPageNote
        baseRunId="base"
        compareRunId="compare"
        clientPages={pages([["compare", "1"]])}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("RunClientPageSinceNote", () => {
  it("names the earlier run's page beside the changes since it", () => {
    render(
      <RunClientPageSinceNote
        runs={[makeRun("now")]}
        previousRuns={[makeRun("before", { runNumber: 11 })]}
        clientPages={pages([
          ["now", "1"],
          ["before", null],
        ])}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Run #11 used the original page and this run used client page v1. Some of these changes can come from the page.",
    );
  });

  it("says nothing new when the earlier run used the same page, or there is none", () => {
    const { container, rerender } = render(
      <RunClientPageSinceNote
        runs={[makeRun("now")]}
        previousRuns={[makeRun("before", { runNumber: 11 })]}
        clientPages={pages([
          ["now", "1"],
          ["before", "1"],
        ])}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <RunClientPageSinceNote
        runs={[makeRun("now")]}
        previousRuns={[]}
        clientPages={pages([["now", "1"]])}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
