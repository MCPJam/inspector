import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const updateOccupation = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useMutation: () => updateOccupation }));
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ setPersonProperties: vi.fn(), register: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { OccupationGate } from "../OccupationGate";

const continueButton = () => screen.getByRole("button", { name: "Continue" });

describe("OccupationGate", () => {
  it("keeps the form disabled and Continue spinning while busy", () => {
    render(<OccupationGate email="jo@acme.com" busy />);
    expect(screen.getByRole("textbox", { name: "Role" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Software Engineer" }),
    ).toBeDisabled();
    expect(continueButton()).toBeDisabled();
    expect(continueButton().querySelector(".animate-spin")).not.toBeNull();
    expect(continueButton().closest("form")).toHaveAttribute(
      "aria-busy",
      "true",
    );
  });

  it("works as before without it", () => {
    render(<OccupationGate email="jo@acme.com" />);
    const role = screen.getByRole("textbox", { name: "Role" });
    expect(role).toBeEnabled();
    expect(continueButton()).toBeDisabled();
    fireEvent.change(role, { target: { value: "Platform Engineer" } });
    expect(continueButton()).toBeEnabled();
    expect(continueButton().querySelector(".animate-spin")).toBeNull();
  });

  it("calls onSaved once the role saves, and not when saving fails", async () => {
    const onSaved = vi.fn();
    render(<OccupationGate email="jo@acme.com" onSaved={onSaved} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Role" }), {
      target: { value: "Platform Engineer" },
    });

    updateOccupation.mockRejectedValueOnce(new Error("down"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    await act(async () => fireEvent.click(continueButton()));
    expect(onSaved).not.toHaveBeenCalled();
    consoleError.mockRestore();

    updateOccupation.mockResolvedValueOnce(null);
    await act(async () => fireEvent.click(continueButton()));
    expect(updateOccupation).toHaveBeenLastCalledWith({
      occupation: "Platform Engineer",
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
