import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ManualSkillReport } from "../manual-skill-report";

const saved = new Map<string, unknown>();
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (query: string, args: { runId: string }) => ({
    data: saved.get(
      query.endsWith(":getEvalSkillEvidence")
        ? JSON.stringify(args)
        : args.runId,
    ),
  }),
}));

function report(manifestDigest: string, discovery = "complete") {
  return {
    status: "completed",
    suiteId: "suite",
    serverId: "id",
    truncated: false,
    turns: [
      {
        serverName: "Acme",
        iterationId: "iteration",
        turnIndex: 0,
        discovery,
        skills: manifestDigest
          ? [
              {
                uri: "skill://same",
                manifestDigest,
                delivery: "delivered",
                reads: 1,
              },
            ]
          : [],
      },
    ],
  };
}

it("loads only the selected Journey turn's saved file versions and reads", async () => {
  saved.set("journey", report("first"));
  saved.set(
    JSON.stringify({
      runId: "journey",
      iterationId: "iteration",
      serverId: "id",
      turnIndex: 0,
    }),
    {
      skills: [
        {
          uri: "skill://same",
          files: [
            { uri: "routing.md", digest: "saved-version" },
            { uri: "notes.md", digest: "another-version" },
          ],
        },
      ],
      reads: [
        { skillUri: "skill://same", uri: "routing.md", status: "verified" },
      ],
    },
  );
  render(<ManualSkillReport runId="journey" journey />);
  expect(screen.queryByText("saved-version")).toBeNull();
  fireEvent.click(screen.getByText("Saved files and reads"));
  expect(await screen.findByText("saved-version")).toBeTruthy();
  expect(screen.getByText("routing.md · verified")).toBeTruthy();
  expect(screen.getByText("notes.md · No recorded read")).toBeTruthy();
});

it("compares saved revisions without replacing the first observation", () => {
  saved.set("original", report("alpha"));
  const stable = report("alpha");
  saved.set("control", {
    ...stable,
    turns: [...stable.turns, { ...stable.turns[0], iterationId: "repeat" }],
  });
  saved.set("changed", report("beta"));
  const view = render(
    <ManualSkillReport baseRunId="original" runId="changed" />,
  );
  expect(screen.getByText(/Skill revisions changed/)).toBeTruthy();
  expect(screen.getByText("alpha")).toBeTruthy();
  expect(screen.getByText("beta")).toBeTruthy();
  expect(
    screen.getAllByText(/Offered · delivered · Verified reads: 1/),
  ).toHaveLength(2);
  view.rerender(<ManualSkillReport baseRunId="original" runId="control" />);
  expect(screen.getByText(/Same skill revisions/)).toBeTruthy();
  view.rerender(<ManualSkillReport runId="original" />);
  expect(screen.getByText("alpha")).toBeTruthy();
  expect(screen.queryByText("beta")).toBeNull();
});

it.each([{ status: "running" }, { status: "failed" }, { suiteId: "other" }])(
  "does not compare ineligible saved runs: %o",
  (change) => {
    saved.set("original", report("alpha"));
    saved.set("other", { ...report("beta"), ...change });
    const { container } = render(
      <ManualSkillReport baseRunId="other" runId="original" />,
    );
    expect(container.textContent).toBe("");
  },
);

it("keeps selected evidence visible without a recorded baseline", () => {
  saved.set("ordinary", null);
  saved.set("selected", report("revision"));
  render(<ManualSkillReport baseRunId="ordinary" runId="selected" />);
  expect(screen.getByText("No baseline evidence available.")).toBeTruthy();
  expect(screen.getByText("revision")).toBeTruthy();
  expect(screen.queryByText(/skill revisions/i)).toBeNull();
});

it("never equates incomplete evidence with a completed empty catalog", () => {
  saved.set("empty", report(""));
  saved.set("partial", report("", "partial"));
  render(<ManualSkillReport baseRunId="empty" runId="partial" />);
  expect(screen.getByText(/Incomplete evidence/)).toBeTruthy();
  expect(screen.getByText("No skills offered.")).toBeTruthy();
  expect(screen.getByText(/Ungraded/)).toBeTruthy();
});

it.each(["beta", ""])(
  "reports a revision change within a run even when both runs saw the same revisions (%s)",
  (secondRevision) => {
    const firstTurn = report("alpha").turns[0];
    const secondTurn = {
      ...report(secondRevision).turns[0],
      iterationId: "another-iteration",
    };
    saved.set("original", {
      ...report("alpha"),
      turns: [firstTurn, secondTurn],
    });
    saved.set("repeat", { ...report("alpha"), turns: [secondTurn, firstTurn] });
    render(<ManualSkillReport baseRunId="original" runId="repeat" />);

    expect(
      screen.getByText(/Skill revisions varied within a run/),
    ).toBeTruthy();
    expect(screen.queryByText(/Same skill revisions/)).toBeNull();
    expect(screen.getAllByText("alpha")).toHaveLength(2);
  },
);
