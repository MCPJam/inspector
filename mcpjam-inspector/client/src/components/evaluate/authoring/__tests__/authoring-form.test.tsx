import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { AuthoringForm } from "../authoring-form";

vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));

it.each([
  ["Goal", 1000],
  ["Goal name (optional)", 120],
  ["Background", 2000],
] as const)(
  "keeps overlong %s pastes editable without saving",
  async (label, limit) => {
    const user = userEvent.setup();
    const editing = label !== "Background";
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
    }
    const field = screen.getByLabelText(label);
    const save = screen.getByText(editing ? "Save goal" : "Save persona");
    await user.clear(field);
    await user.paste("a".repeat(limit + 1));
    expect(field).toHaveValue("a".repeat(limit + 1));
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Shorten");
    await user.keyboard("{Backspace}");
    expect(save).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
