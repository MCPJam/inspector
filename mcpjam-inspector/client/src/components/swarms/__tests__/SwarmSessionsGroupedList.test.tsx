import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SwarmSessionsGroupedList } from "../SwarmSessionsGroupedList";
import type { JourneySessionRow } from "@/lib/swarm-api";
import type { SwarmSessionRunGroup } from "@/lib/swarm-api";

vi.mock("@mcpjam/design-system/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function renderRow(row: JourneySessionRow) {
  return <button type="button">{row.visitorDisplayName}</button>;
}

function group(
  runId: string,
  label: string,
  rowIds: string[],
): SwarmSessionRunGroup {
  return {
    runId,
    latestActivityAt: Date.now(),
    rows: rowIds.map((id) => ({
      id,
      chatSessionId: `cs-${id}`,
      projectId: "p1",
      hostId: "h1",
      journeyRefId: runId,
      startedAt: 0,
      visitorDisplayName: label,
    })),
  };
}

describe("SwarmSessionsGroupedList", () => {
  it("expands only the first group by default", () => {
    const groups = [
      group("goal-a", "Persona A", ["s1"]),
      group("goal-b", "Persona B", ["s2"]),
      group("goal-c", "Persona C", ["s3"]),
    ];
    const runLabels = new Map([
      ["goal-a", "Create rollup view for resource allocation"],
      ["goal-b", "Set up blocker escalation automation"],
      ["goal-c", "Set up automated workflow for new project intake"],
    ]);

    render(
      <SwarmSessionsGroupedList
        groups={groups}
        renderRow={renderRow}
        selectedThreadId={null}
        runLabels={runLabels}
        groupUnit="goal"
      />,
    );

    expect(
      screen.getByTestId("swarm-goal-group-goal-a-content"),
    ).toHaveAttribute("data-state", "open");
    expect(
      screen.getByTestId("swarm-goal-group-goal-b-content"),
    ).toHaveAttribute("data-state", "closed");
    expect(
      screen.getByTestId("swarm-goal-group-goal-c-content"),
    ).toHaveAttribute("data-state", "closed");

    expect(
      within(screen.getByTestId("swarm-goal-group-goal-a-content")).getByText(
        "Persona A",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Persona B")).toBeNull();
    expect(screen.queryByText("Persona C")).toBeNull();
  });

  it("toggles a collapsed group open on trigger click", async () => {
    const user = userEvent.setup();
    const groups = [
      group("goal-a", "Persona A", ["s1"]),
      group("goal-b", "Persona B", ["s2"]),
    ];

    render(
      <SwarmSessionsGroupedList
        groups={groups}
        renderRow={renderRow}
        selectedThreadId={null}
        groupUnit="goal"
      />,
    );

    await user.click(screen.getByTestId("swarm-goal-group-goal-b-trigger"));

    expect(
      screen.getByTestId("swarm-goal-group-goal-b-content"),
    ).toHaveAttribute("data-state", "open");
    expect(screen.getByText("Persona B")).toBeInTheDocument();
  });

  it("opens the group that holds the selected session, wherever it sits", () => {
    const groups = [
      group("goal-a", "Persona A", ["s1"]),
      group("goal-b", "Persona B", ["s2"]),
    ];

    render(
      <SwarmSessionsGroupedList
        groups={groups}
        renderRow={renderRow}
        selectedThreadId="s2"
        groupUnit="goal"
      />,
    );

    expect(
      screen.getByTestId("swarm-goal-group-goal-b-content"),
    ).toHaveAttribute("data-state", "open");
    expect(screen.getByText("Persona B")).toBeInTheDocument();
  });

  it("opens the holding group when its row arrives on a later page", () => {
    const props = {
      renderRow,
      selectedThreadId: "s2",
      groupUnit: "goal" as const,
    };

    // goal-b must already be MOUNTED and closed, so that opening it can only
    // come from the effect that watches for the selection arriving. Mounting
    // it fresh with the row already inside would open it through the
    // `useState(defaultOpen || holdsSelection)` initializer instead, and the
    // effect this test names would never run.
    const { rerender } = render(
      <SwarmSessionsGroupedList
        groups={[
          group("goal-a", "Persona A", ["s1"]),
          group("goal-b", "Goal B", []),
        ]}
        {...props}
      />,
    );
    expect(
      screen.getByTestId("swarm-goal-group-goal-b-content"),
    ).toHaveAttribute("data-state", "closed");

    // The selected row lands in the already-mounted group on a later page.
    rerender(
      <SwarmSessionsGroupedList
        groups={[
          group("goal-a", "Persona A", ["s1"]),
          group("goal-b", "Persona B", ["s2"]),
        ]}
        {...props}
      />,
    );

    expect(
      screen.getByTestId("swarm-goal-group-goal-b-content"),
    ).toHaveAttribute("data-state", "open");
  });

  it("labels a null runId as ungrouped and tolerates empty rows", () => {
    const ungrouped: SwarmSessionRunGroup = {
      runId: null,
      latestActivityAt: Date.now(),
      rows: [],
    };

    render(
      <SwarmSessionsGroupedList
        groups={[ungrouped]}
        renderRow={renderRow}
        selectedThreadId={null}
        groupUnit="goal"
      />,
    );

    const section = screen.getByTestId("swarm-goal-group-ungrouped");
    expect(within(section).getByText("Ungrouped conversations")).toBeInTheDocument();
    expect(within(section).getByText("0 sessions")).toBeInTheDocument();
  });

  it("renders conversation actions supplied by the caller", async () => {
    const user = userEvent.setup();
    const onSelectThread = vi.fn();

    render(
      <SwarmSessionsGroupedList
        groups={[group("goal-a", "Persona A", ["s1"])]}
        renderRow={(row) => (
          <button type="button" onClick={() => onSelectThread(row.id)}>
            {row.visitorDisplayName}
          </button>
        )}
        selectedThreadId={null}
        groupUnit="goal"
      />,
    );

    await user.click(screen.getByRole("button", { name: "Persona A" }));
    expect(onSelectThread).toHaveBeenCalledWith("s1");
  });

  it("falls back to a short id when no label is known for the run", () => {
    render(
      <SwarmSessionsGroupedList
        groups={[group("run-abcdef123456", "Persona A", ["s1"])]}
        renderRow={renderRow}
        selectedThreadId={null}
      />,
    );
    expect(screen.getByText("Run 123456")).toBeInTheDocument();
  });

  it("tints group headers so they sit above session rows", () => {
    render(
      <SwarmSessionsGroupedList
        groups={[
          group("goal-a", "Persona A", ["s1"]),
          group("goal-b", "Persona B", ["s2"]),
        ]}
        renderRow={renderRow}
        selectedThreadId={null}
        groupUnit="goal"
      />,
    );

    const openTrigger = screen.getByTestId("swarm-goal-group-goal-a-trigger");
    const closedTrigger = screen.getByTestId("swarm-goal-group-goal-b-trigger");
    expect(openTrigger).toHaveClass("bg-muted", "py-1.5");
    expect(closedTrigger).toHaveClass("bg-muted", "py-1.5");
    expect(openTrigger).toHaveAttribute("data-state", "open");
    expect(closedTrigger).toHaveAttribute("data-state", "closed");
    // Paper shows through between muted bars so collapsed groups don't fuse.
    expect(screen.getByTestId("swarm-sessions-grouped-list")).toHaveClass(
      "gap-1",
    );
  });
});
