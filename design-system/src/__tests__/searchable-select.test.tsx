// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
});
