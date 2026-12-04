import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BudgetSettingRow } from "../budget-setting-row";

const MINUTE_BOUNDS = { min: 60_000, max: 43_200_000 };
const CASE_BOUNDS = { min: 1, max: 100 };

describe("BudgetSettingRow", () => {
  it("shows a clock in its unit, with the inherited default when blank", () => {
    const onChange = vi.fn();
    render(
      <BudgetSettingRow
        settingKey="runTimeoutMs"
        label="Whole-run timeout"
        hint="A backstop for the whole run."
        unit="minutes"
        unitMs={60_000}
        bounds={MINUTE_BOUNDS}
        defaultMs={1_800_000}
        value={undefined}
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("spinbutton", { name: "Whole-run timeout" });
    expect(input).toHaveAttribute("placeholder", "30");
    expect(input).toHaveAttribute("step", "any");
    expect(screen.getByText("minutes")).toBeVisible();
    expect(screen.getByText("inheriting the platform default")).toBeVisible();
    fireEvent.change(input, { target: { value: "45" } });
    expect(onChange).toHaveBeenLastCalledWith(2_700_000);
  });

  it("shows a count with no unit, no default and no inheritance note", () => {
    const onChange = vi.fn();
    const row = (value: number | undefined) => (
      <BudgetSettingRow
        settingKey="maxConcurrentCases"
        label="Max concurrent cases"
        hint="How many cases run at once."
        unitMs={1}
        step="1"
        bounds={CASE_BOUNDS}
        placeholder="No limit"
        blankNote={null}
        value={value}
        onChange={onChange}
      />
    );
    const { container, rerender } = render(row(undefined));
    const input = screen.getByRole("spinbutton", {
      name: "Max concurrent cases",
    });
    expect(input).toHaveAttribute("placeholder", "No limit");
    expect(input).toHaveAttribute("step", "1");
    expect(input).toHaveAttribute("min", "1");
    expect(input).toHaveAttribute("max", "100");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("inheriting the platform default")).toBeNull();
    expect(container.querySelector('[data-setting-key="maxConcurrentCases"]'))
      .toBeTruthy();
    fireEvent.change(input, { target: { value: "3" } });
    expect(onChange).toHaveBeenLastCalledWith(3);
    // Kept as typed, so the draft can refuse it instead of rounding it.
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(onChange).toHaveBeenLastCalledWith(1.5);
    rerender(row(3));
    expect(input).toHaveValue(3);
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("ties the inline error to the input", () => {
    render(
      <BudgetSettingRow
        settingKey="maxConcurrentCases"
        label="Max concurrent cases"
        hint="How many cases run at once."
        unitMs={1}
        step="1"
        bounds={CASE_BOUNDS}
        placeholder="No limit"
        blankNote={null}
        value={0}
        onChange={vi.fn()}
        error="Enter a whole number from 1 to 100, or leave it blank for no limit."
      />,
    );
    const input = screen.getByRole("spinbutton", {
      name: "Max concurrent cases",
    });
    expect(input).toHaveValue(0);
    expect(input).toHaveAttribute("aria-invalid", "true");
    const message = screen.getByRole("alert");
    expect(message).toHaveTextContent(
      "Enter a whole number from 1 to 100, or leave it blank for no limit.",
    );
    expect(input).toHaveAttribute("aria-describedby", message.id);
  });
});
