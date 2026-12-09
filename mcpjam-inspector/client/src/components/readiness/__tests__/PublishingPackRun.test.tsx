import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PublishingPackRun } from "../PublishingPackRun";
const query = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useQuery: query }));

describe("pack run progress", () => {
  it("displays the status from the membership-scoped public run receipt", () => {
    query.mockReturnValue({ id: "run-1", status: "completed" });
    render(<PublishingPackRun runId="run-1" />);
    expect(screen.getByRole("status")).toHaveTextContent("Reviewer run run-1 · Completed");
  });
  it("marks a missing run as unavailable", () => {
    query.mockReturnValue(null);
    render(<PublishingPackRun runId="missing" />);
    expect(screen.getByRole("status")).toHaveTextContent("Unavailable");
  });
});
