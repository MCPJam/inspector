import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { toast } from "@/lib/toast";
import { SwarmPersonaGoals } from "../swarm-persona-goals";

describe("SwarmPersonaGoals", () => {
  it("does not offer to save the opened text after a teammate renames the goal", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const goal = (text: string) => [{ _id: "journey-1", goal: text }];
    const { rerender } = render(
      <SwarmPersonaGoals journeys={goal("Reconcile payouts")} onSave={onSave} onDelete={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /edit goal/i }));
    const form = screen.getByRole("form", { name: "Edit goal" });
    const save = within(form).getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();

    rerender(
      <SwarmPersonaGoals journeys={goal("Reconcile refunds")} onSave={onSave} onDelete={vi.fn()} />,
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

  it("blocks a goal past its limit and saves one at the limit", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <SwarmPersonaGoals
        journeys={[{ _id: "journey-1", goal: "Reconcile payouts" }]}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /edit goal/i }));
    const form = screen.getByRole("form", { name: "Edit goal" });
    const input = within(form).getByRole("textbox", { name: "Goal" });
    const save = within(form).getByRole("button", { name: "Save changes" });

    fireEvent.change(input, { target: { value: "g".repeat(1_001) } });
    expect(input).toHaveAccessibleDescription(
      "Shorten this to 1,000 characters or fewer. It has 1,001 now.",
    );
    expect(save).toBeDisabled();
    fireEvent.submit(form);
    expect(onSave).not.toHaveBeenCalled();

    // Outer whitespace is trimmed before the backend counts.
    fireEvent.change(input, { target: { value: ` ${"g".repeat(1_000)} ` } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith("journey-1", "g".repeat(1_000)),
    );
  });

  it("keeps the draft open on a failed save and retries cleanly", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(undefined);
    try {
      render(
        <SwarmPersonaGoals
          journeys={[{ _id: "journey-1", goal: "Reconcile payouts" }]}
          onSave={onSave}
          onDelete={vi.fn()}
        />,
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: /edit goal/i }));
      const form = screen.getByRole("form", { name: "Edit goal" });
      const input = within(form).getByRole("textbox", { name: "Goal" });
      await user.clear(input);
      await user.type(input, "Reconcile failed payouts");

      const save = within(form).getByRole("button", { name: "Save changes" });
      await user.click(save);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Couldn’t save goal changes. Try again.",
        ),
      );
      expect(input).toHaveValue("Reconcile failed payouts");
      expect(save).toBeEnabled();

      await user.click(save);
      await waitFor(() =>
        expect(screen.queryByRole("form", { name: "Edit goal" })).not.toBeInTheDocument(),
      );
      expect(onSave).toHaveBeenNthCalledWith(
        2,
        "journey-1",
        "Reconcile failed payouts",
      );
    } finally {
      toastError.mockRestore();
    }
  });

  it("shows the backend validation message inline and in the toast when the goal is rejected", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    const backendMessage =
      "This goal has 26 parts, but the limit is 25. Shorten or split it into separate goals.";
    const onSave = vi.fn().mockRejectedValueOnce({
      data: { code: "VALIDATION", message: backendMessage },
    });
    try {
      render(
        <SwarmPersonaGoals
          journeys={[{ _id: "journey-1", goal: "Reconcile payouts" }]}
          onSave={onSave}
        />,
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: /edit goal/i }));
      const form = screen.getByRole("form", { name: "Edit goal" });
      const input = within(form).getByRole("textbox", { name: "Goal" });
      await user.clear(input);
      await user.type(input, "Too many parts");

      await user.click(within(form).getByRole("button", { name: "Save changes" }));

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(backendMessage),
      );
      expect(within(form).getByRole("alert")).toHaveTextContent(backendMessage);
    } finally {
      toastError.mockRestore();
    }
  });
});
