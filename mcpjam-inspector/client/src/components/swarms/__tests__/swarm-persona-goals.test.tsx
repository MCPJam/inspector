import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SwarmPersonaGoals } from "../swarm-persona-goals";

describe("SwarmPersonaGoals", () => {
  it("does not offer to save the opened text after a teammate renames the goal", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const goal = (text: string) => [{ _id: "journey-1", goal: text }];
    const { rerender } = render(
      <SwarmPersonaGoals journeys={goal("Reconcile payouts")} onSave={onSave} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /edit goal/i }));
    const form = screen.getByRole("form", { name: "Edit goal" });
    const save = within(form).getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();

    rerender(
      <SwarmPersonaGoals journeys={goal("Reconcile refunds")} onSave={onSave} />,
    );
    expect(within(form).getByRole("textbox", { name: "Goal" })).toHaveValue(
      "Reconcile payouts",
    );
    expect(save).toBeDisabled();

    await user.type(within(form).getByRole("textbox", { name: "Goal" }), " now");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(onSave).toHaveBeenCalledWith("journey-1", "Reconcile payouts now");
  });
});
