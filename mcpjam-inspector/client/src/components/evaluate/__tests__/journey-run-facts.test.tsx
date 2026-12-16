import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { JourneyRunFacts } from "../journey-run-facts";

const mocks = vi.hoisted(() => ({ enabled: true, query: vi.fn() }));
vi.mock("@/hooks/useEvalsPreview", () => ({ useEvalsPreview: () => mocks.enabled }));
vi.mock("@/hooks/use-soft-query", () => ({ useSoftQuery: mocks.query }));

beforeEach(() => {
  mocks.enabled = true;
  mocks.query.mockReset();
});

it("uses the run’s exact saved revision and hides it when Preview access is lost", () => {
  mocks.query.mockReturnValue({
    data: { _id: "r1", revision: 1, goal: { goal: "Return the original echo." } },
  });
  const { rerender } = render(<JourneyRunFacts projectId="project" revisionId="r1" />);
  expect(mocks.query).toHaveBeenCalledWith(
    "testSuites:getEvalScenarioRevision",
    { projectId: "project", revisionId: "r1" },
  );
  expect(screen.getByText("Revision 1")).toBeVisible();
  expect(screen.getByText("Return the original echo.")).toBeVisible();

  mocks.enabled = false;
  rerender(<JourneyRunFacts projectId="project" revisionId="r1" />);
  expect(mocks.query).toHaveBeenLastCalledWith("testSuites:getEvalScenarioRevision", "skip");
  expect(screen.queryByText("Return the original echo.")).toBeNull();
});
