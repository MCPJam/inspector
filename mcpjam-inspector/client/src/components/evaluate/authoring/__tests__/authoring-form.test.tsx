import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AuthoringForm } from "../authoring-form";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));

it.each([
  ["Goal", 1000],
  ["Goal name (optional)", 120],
  ["Background", 2000],
  ["Name", 120],
  ["Role", 120],
] as const)(
  "keeps overlong %s pastes editable without saving",
  async (label, limit) => {
    const user = userEvent.setup();
    const editing = label.startsWith("Goal");
    const persona = {
      _id: "one",
      personaId: "ann",
      name: "Ann",
      role: "Buyer",
      notes: "",
    };
    const goal = { _id: "g1", personaRefId: "one", goal: "Find deals" };
    render(
      <AuthoringForm
        projectId="p"
        clients={[]}
        onClose={vi.fn()}
        persona={editing ? persona : undefined}
        goal={editing ? goal : undefined}
      />,
    );
    if (!editing) {
      await user.type(screen.getByLabelText("Name"), "Ann");
      await user.type(screen.getByLabelText("Role"), "Buyer");
      await user.type(screen.getByLabelText("Background"), "Tracks revenue");
    }
    const field = screen.getByLabelText(label);
    const save = screen.getByText(editing ? "Save goal" : "Save persona");
    await user.clear(field);
    await user.paste("a".repeat(limit + 1));
    if (label === "Background" || label === "Goal") {
      expect(screen.getByRole("dialog")).toHaveClass(
        "max-h-[calc(100dvh-2rem)]",
        "overflow-y-auto",
      );
      expect(field).toHaveClass("max-h-40", "overflow-y-auto");
    }
    expect(field).toHaveValue("a".repeat(limit + 1));
    expect(save).toBeDisabled();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Shorten/);
    await user.keyboard("{Backspace}");
    expect(save).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
