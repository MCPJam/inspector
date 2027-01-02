import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ToolCallGroup,
  formatToolDuration,
  toolGroupLabel,
  type ToolCallGroupItem,
} from "../tool-call-group";

const calls: ToolCallGroupItem[] = [
  {
    id: "1",
    toolName: "search_issues",
    summary: "Searched issues",
    status: "done",
    durationMs: 600,
    input: { q: "login" },
    output: { total: 3 },
  },
  {
    id: "2",
    toolName: "get_issue",
    summary: "Read ENG-412",
    status: "done",
    durationMs: 900,
  },
];

describe("toolGroupLabel", () => {
  it("names the running call", () => {
    expect(
      toolGroupLabel([calls[0], { ...calls[1], status: "running" }]),
    ).toBe("Read ENG-412");
  });

  it("counts calls and failures once settled", () => {
    expect(toolGroupLabel(calls)).toBe("Used 2 tools");
    expect(toolGroupLabel([calls[0]])).toBe("Searched issues");
    expect(toolGroupLabel([{ ...calls[0], status: "error" }])).toBe(
      "Searched issues, failed",
    );
    expect(toolGroupLabel([calls[0], { ...calls[1], status: "error" }])).toBe(
      "Used 2 tools, 1 failed",
    );
  });
});

it("formats durations", () => {
  expect(formatToolDuration(240)).toBe("240ms");
  expect(formatToolDuration(1500)).toBe("1.5s");
});

it("opens to each call and then to a call's payloads", () => {
  render(<ToolCallGroup calls={calls} />);
  expect(screen.getByText("1.5s")).toBeVisible();
  expect(screen.queryByText("Searched issues")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /Used 2 tools/ }));
  expect(screen.getByText(/login/, { selector: ".json-string" }).closest("[inert]")).not.toBeNull();
  const row = screen.getByRole("button", { name: /Searched issues/ });
  expect(screen.getByRole("button", { name: /Read ENG-412/ })).toBeDisabled();

  fireEvent.click(row);
  expect(row).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText(/login/, { selector: ".json-string" }).closest("[inert]")).toBeNull();
  // Muted tokens fall below 4.5:1 at this size, so labels use the
  // reading foreground.
  for (const label of ["Input", "Output", "Used 2 tools", "Searched issues"])
    expect(screen.getAllByText(label)[0].className).not.toMatch(/muted-foreground/);
});

it("renders nothing without calls", () => {
  const { container } = render(<ToolCallGroup calls={[]} />);
  expect(container).toBeEmptyDOMElement();
});
