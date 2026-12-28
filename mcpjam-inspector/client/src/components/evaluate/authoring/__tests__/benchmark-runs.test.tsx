import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BenchmarkRuns } from "../benchmark-runs";
const mocks = vi.hoisted(() => ({ status: "CanLoadMore" }));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({
    status: mocks.status,
    results: [],
    loadMore: vi.fn(),
  }),
}));
it.each(["CanLoadMore", "LoadingMore", "LoadingFirstPage"])(
  "does not claim an empty run history while pagination is %s",
  (status) => {
    mocks.status = status;
    render(<BenchmarkRuns suiteId="benchmark" onOpen={vi.fn()} />);
    expect(screen.queryByText(/No runs yet/)).not.toBeInTheDocument();
  },
);
it("shows the empty history only after exhausting pagination", () => {
  mocks.status = "Exhausted";
  render(<BenchmarkRuns suiteId="benchmark" onOpen={vi.fn()} />);
  expect(screen.getByText(/No runs yet/)).toBeVisible();
});
