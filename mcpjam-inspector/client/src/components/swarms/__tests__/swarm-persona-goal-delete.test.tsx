import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/lib/toast";
import { SwarmPersonaGoals } from "../swarm-persona-goals";
import { goalPreview } from "../swarm-persona-goal-delete";

type Goal = { _id: string; goal: string };

function Harness({
  initial,
  archive,
}: {
  initial: Goal[];
  archive: (id: string) => Promise<void>;
}) {
  const [journeys, setJourneys] = useState(initial);
  return (
    <SwarmPersonaGoals
      journeys={journeys}
      onSave={vi.fn()}
      onDelete={async (id) => {
        await archive(id);
        setJourneys((current) =>
          current.filter((journey) => journey._id !== id),
        );
      }}
    />
  );
}

const goals = (...texts: string[]) =>
  texts.map((goal, index) => ({ _id: `journey-${index + 1}`, goal }));

async function confirmDelete(
  user: ReturnType<typeof userEvent.setup>,
  goal: string,
) {
  await user.click(
    screen.getByRole("button", { name: `Delete goal: ${goal}` }),
  );
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Delete goal" }));
}

describe("deleting a persona goal", () => {
  afterEach(() => vi.restoreAllMocks());

  it("archives the goal and focuses the next one, then the empty state", async () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    render(
      <Harness
        initial={goals("Refund", "Reconcile", "Close books")}
        archive={archive}
      />,
    );
    const user = userEvent.setup();

    await confirmDelete(user, "Reconcile");
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(archive).toHaveBeenCalledWith("journey-2");
    expect(screen.queryByText("Reconcile")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit goal: Close books" }),
      ).toHaveFocus(),
    );

    await confirmDelete(user, "Close books");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit goal: Refund" }),
      ).toHaveFocus(),
    );

    await confirmDelete(user, "Refund");
    const empty = await screen.findByText(
      "No goals yet. Add a goal to include this persona in new swarms.",
    );
    await waitFor(() => expect(empty).toHaveFocus());
  });

  it("says past runs stay and does nothing on Cancel", async () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    render(<Harness initial={goals("Refund")} archive={archive} />);
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: "Delete goal: Refund" });

    await user.click(trigger);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveAccessibleDescription(
      "“Refund” will be hidden from this persona and new swarms. Past runs will remain available in Sessions.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(archive).not.toHaveBeenCalled();
    expect(screen.getByText("Refund")).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("focuses the adjacent goal's open edit form", async () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    render(
      <Harness
        initial={goals("Refund", "Reconcile", "Close books")}
        archive={archive}
      />,
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Edit goal: Refund" }));
    await user.click(
      screen.getByRole("button", { name: "Edit goal: Reconcile" }),
    );
    await confirmDelete(user, "Close books");

    await waitFor(() =>
      expect(screen.getByDisplayValue("Reconcile")).toHaveFocus(),
    );
  });

  it("keeps the dialog and the goal when the delete fails", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const archive = vi
      .fn()
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(undefined);
    render(<Harness initial={goals("Refund")} archive={archive} />);
    const user = userEvent.setup();

    await confirmDelete(user, "Refund");
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Couldn’t delete this goal. Try again.",
      ),
    );
    const dialog = screen.getByRole("alertdialog");
    const retry = within(dialog).getByRole("button", { name: "Delete goal" });
    expect(retry).toBeEnabled();
    expect(screen.getByText("Refund")).toBeInTheDocument();

    await user.click(retry);
    await waitFor(() =>
      expect(screen.queryByText("Refund")).not.toBeInTheDocument(),
    );
  });

  it("shortens a long goal in the dialog", async () => {
    const long = "g".repeat(1_000);
    render(<Harness initial={goals(long)} archive={vi.fn()} />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: `Delete goal: ${long}` }));
    const description = within(
      await screen.findByRole("alertdialog"),
    ).getByText(/will be hidden/);

    expect(description.textContent).toContain(`“${"g".repeat(140)}…”`);
    expect(description.textContent).not.toContain("g".repeat(141));
  });

  it("leaves short goals whole and never splits a character", () => {
    expect(goalPreview("Refund")).toBe("Refund");
    expect(goalPreview("g".repeat(140))).toBe("g".repeat(140));
    expect(goalPreview(`${"g".repeat(139)}😀 more`)).toBe(
      `${"g".repeat(139)}…`,
    );
  });
});
