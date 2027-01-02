import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FindingSummary } from "../finding-summary";
import type { ActionableFinding } from "@/lib/insights-envelope-api";

vi.mock("@/lib/clipboard", () => ({ copyToClipboard: async () => true }));

function finding(
  overrides: Partial<ActionableFinding> = {},
): ActionableFinding {
  return {
    id: "finding-1",
    signalFingerprint: "finding-1",
    title: "Agents leave out the folder",
    category: "unknown",
    attribution: "unknown",
    actionTarget: "investigate",
    actionability: "investigate",
    severity: "high",
    confidence: "medium",
    observed: "create_note failed without a folder.",
    recommendation: "Default the folder to the inbox.",
    acceptanceCriteria: [],
    affected: { count: 2, total: 10, unit: "iterations" },
    evidence: [
      { iterationId: "it_1", kind: "transcript", excerpt: "" },
      { iterationId: "it_2", kind: "transcript", excerpt: "" },
    ],
    ...overrides,
  };
}

const openDetails = () =>
  fireEvent.click(screen.getByRole("button", { name: "See details" }));

describe("FindingSummary", () => {
  it("offers copy by default and lets report sections hide it", () => {
    const props = {
      finding: finding(),
      provenance: null,
      view: "deterministic" as const,
    };
    const { rerender } = render(<FindingSummary {...props} />);
    const name = "Copy investigation prompt";
    expect(screen.getByRole("button", { name })).toBeVisible();
    rerender(<FindingSummary {...props} showCopy={false} />);
    expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("shows no stage or count line for an eval finding", () => {
    render(
      <FindingSummary
        finding={finding()}
        provenance={null}
        view="deterministic"
      />,
    );
    expect(screen.queryByTestId("unified-finding-classification")).toBeNull();
    openDetails();
    expect(screen.getByText("Affected iterations · 2 of 10")).toBeVisible();
  });

  it("shows a report finding's level, stage and share of sessions", () => {
    render(
      <FindingSummary
        finding={finding({
          severity: "critical",
          stage: "call",
          affected: { count: 2, total: 10, unit: "sessions" },
        })}
        provenance={null}
        view="deterministic"
      />,
    );
    const line = screen.getByTestId("unified-finding-classification");
    expect(within(line).getByText("CRITICAL")).toBeVisible();
    expect(within(line).getByText("Tool call")).toBeVisible();
    expect(line).toHaveTextContent("2 of 10 sessions");
  });

  it("leaves the level out until a reviewer sets one", () => {
    render(
      <FindingSummary
        finding={finding({
          severity: null,
          stage: "userValue",
          affected: { count: 2, total: 10, unit: "sessions" },
        })}
        provenance={null}
        view="deterministic"
      />,
    );
    const line = screen.getByTestId("unified-finding-classification");
    expect(line).toHaveTextContent(/^User value2 of 10 sessions$/);
  });

  it("names sessions, not iterations, and opens one as a session", () => {
    const onOpenEvidence = vi.fn();
    render(
      <FindingSummary
        finding={finding({
          stage: "call",
          affected: { count: 2, total: 10, unit: "sessions" },
        })}
        provenance={null}
        view="deterministic"
        onOpenEvidence={onOpenEvidence}
        iterationRows={{
          it_1: {
            iterationId: "it_1",
            caseTitle: "Create a meeting note",
            iterationNumber: null,
            client: "Test Client A session 1",
            model: null,
            result: "unknown",
            resultLabel: "Judge error",
            canOpen: true,
          },
        }}
      />,
    );
    openDetails();
    expect(screen.getByText("Affected sessions · 2 of 10")).toBeVisible();
    const list = screen.getByTestId("affected-iterations");
    expect(within(list).getByText("Judge error")).toBeVisible();
    expect(
      within(list).getByText(
        "This session isn't loaded on this page. Open it from the run list.",
      ),
    ).toBeVisible();
    fireEvent.click(within(list).getAllByRole("button", { name: /Open/ })[0]);
    expect(onOpenEvidence).toHaveBeenCalledWith({
      kind: "session",
      id: "it_1",
    });
  });
});
