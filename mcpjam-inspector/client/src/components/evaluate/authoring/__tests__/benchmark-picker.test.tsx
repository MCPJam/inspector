import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { BenchmarkPicker } from "../benchmark-picker";

it("stages comparisons, discards on cancel, and allows removing the last column", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const benchmarks = [
    { id: "a", name: "Alpha" },
    { id: "b", name: "Beta" },
  ];
  const picker = (value: string[]) => (
    <BenchmarkPicker
      benchmarks={benchmarks}
      value={value}
      onChange={onChange}
    />
  );
  const { rerender } = render(picker([]));
  const click = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  await click("Add Benchmark");
  await click("Select all");
  await click("Cancel");
  expect(onChange).not.toHaveBeenCalled();
  await click("Add Benchmark");
  expect(screen.getByRole("checkbox", { name: "Alpha" })).not.toBeChecked();
  await click("Select all");
  await click("Apply");
  expect(onChange).toHaveBeenLastCalledWith(["a", "b"]);
  rerender(picker(["a", "b"]));
  await click("Add Benchmark");
  await click("Clear all");
  expect(onChange).toHaveBeenCalledTimes(1);
  await click("Apply");
  expect(onChange).toHaveBeenLastCalledWith([]);
  rerender(picker(["b"]));
  await click("Hide Beta column");
  expect(onChange).toHaveBeenCalledTimes(3);
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it("bounds selection and excludes revoked IDs at Apply", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const benchmarks = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    name: "Suite " + i,
  }));
  const value = benchmarks.slice(0, 8).map((b) => b.id);
  const { rerender } = render(
    <BenchmarkPicker
      benchmarks={benchmarks}
      value={value}
      onChange={onChange}
    />,
  );
  await user.click(screen.getByText("Add Benchmark"));
  expect(screen.getByRole("checkbox", { name: "Suite 8" })).toBeDisabled();
  rerender(
    <BenchmarkPicker
      benchmarks={benchmarks.slice(1)}
      value={value}
      onChange={onChange}
    />,
  );
  await user.click(screen.getByText("Apply"));
  expect(onChange).toHaveBeenCalledWith(value.slice(1));
});
