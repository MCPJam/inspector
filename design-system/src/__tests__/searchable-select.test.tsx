// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { SearchableSelect } from "../components/searchable-select";

afterEach(cleanup);

const OPTIONS = [
  { value: "all", label: "All servers" },
  { value: "srv_1", label: "Alpha" },
  { value: "srv_2", label: "Beta" },
  { value: "srv_3", label: "Gamma" },
];

describe("SearchableSelect", () => {
  it("filters options case-insensitively and selects a match", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    render(
      <SearchableSelect
        options={OPTIONS}
        value="all"
        onValueChange={onValueChange}
        ariaLabel="Server"
        searchPlaceholder="Search servers…"
        emptyMessage="No servers match your search."
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Server" }));
    const search = screen.getByRole("searchbox", { name: "Search servers…" });
    await user.type(search, "gam");

    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Gamma"]);

    await user.click(screen.getByRole("option", { name: "Gamma" }));
    expect(onValueChange).toHaveBeenCalledWith("srv_3");
  });

  it("shows emptyMessage when nothing matches and resets query after closing", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [value, setValue] = useState("all");
      return (
        <SearchableSelect
          options={OPTIONS}
          value={value}
          onValueChange={setValue}
          ariaLabel="Server"
          searchPlaceholder="Search servers…"
          emptyMessage="No servers match your search."
        />
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole("combobox", { name: "Server" }));
    const search = screen.getByRole("searchbox", { name: "Search servers…" });
    await user.type(search, "zzz");

    expect(screen.getByText("No servers match your search.")).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getAllByRole("option")).toHaveLength(4);

    await user.type(search, "alp{Enter}");
    expect(screen.getByRole("combobox", { name: "Server" })).toHaveTextContent(
      "Alpha",
    );

    // Reopening starts with a cleared search box.
    await user.click(screen.getByRole("combobox", { name: "Server" }));
    expect(
      screen.getByRole("searchbox", { name: "Search servers…" }),
    ).toHaveValue("");
  });

  it("opens on ArrowDown from trigger and navigates options with arrow keys", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    render(
      <SearchableSelect
        options={OPTIONS}
        value="all"
        onValueChange={onValueChange}
        ariaLabel="Server"
        searchPlaceholder="Search servers…"
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Server" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");

    const scrollIntoView = vi.fn();
    for (const option of screen.getAllByRole("option")) {
      option.scrollIntoView = scrollIntoView;
    }

    const search = screen.getByRole("searchbox", { name: "Search servers…" });
    await user.type(search, "a"); // matches All servers, Alpha, Beta, Gamma
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(onValueChange).toHaveBeenCalledWith("srv_2");
  });

  it("prevents form submission on Enter when search has no matches and ignores IME composition Enter", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const onSubmit = vi.fn((event) => event.preventDefault());

    render(
      <form onSubmit={onSubmit}>
        <SearchableSelect
          options={OPTIONS}
          value="srv_1"
          onValueChange={onValueChange}
          ariaLabel="Server"
          searchPlaceholder="Search servers…"
          emptyMessage="No servers match your search."
        />
        <button type="submit">Submit</button>
      </form>,
    );

    await user.click(screen.getByRole("combobox", { name: "Server" }));
    const search = screen.getByRole("searchbox", { name: "Search servers…" });

    // IME composition Enter must not commit a selection.
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(onValueChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("searchbox", { name: "Search servers…" }),
    ).toBeInTheDocument();

    // Unmatched search + Enter must not submit the enclosing form.
    await user.type(search, "zzz{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
