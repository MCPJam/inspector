import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { JourneyRunFacts } from "../journey-run-facts";

const projectId = "k5700000000000000000000000a";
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
  const facts = (
    <MemoryRouter>
      <JourneyRunFacts projectId={projectId} revisionId="r1" />
    </MemoryRouter>
  );
  const { rerender } = render(facts);
  expect(mocks.query).toHaveBeenCalledWith(
    "testSuites:getEvalScenarioRevision",
    { projectId, revisionId: "r1" },
  );
  expect(screen.getByRole("link", { name: "Revision 1" })).toHaveAttribute(
    "href",
    `/p/${projectId}/evaluate/preview?revision=r1`,
  );
  expect(screen.getByText("Return the original echo.")).toBeVisible();

  mocks.enabled = false;
  rerender(
    <MemoryRouter>
      <JourneyRunFacts projectId={projectId} revisionId="r1" />
    </MemoryRouter>,
  );
  expect(mocks.query).toHaveBeenLastCalledWith("testSuites:getEvalScenarioRevision", "skip");
  expect(screen.queryByText("Return the original echo.")).toBeNull();
});

it("waits for the revision query before suggesting recovery", () => {
  mocks.query.mockReturnValue({ data: undefined });
  render(<JourneyRunFacts projectId={projectId} revisionId="r1" />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading saved Journey revision…");
});

it.each([
  { error: new Error("Private backend detail") },
  { data: null },
  { data: { _id: "another-revision" } },
])("offers recovery when the saved revision cannot be read (%j)", (result) => {
  mocks.query.mockReturnValue(result);
  render(
    <MemoryRouter>
      <JourneyRunFacts projectId={projectId} revisionId="r1" />
    </MemoryRouter>,
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Couldn’t load the saved Journey revision. Reload the page or choose another run.",
  );
  expect(screen.queryByText("Private backend detail")).toBeNull();
});
