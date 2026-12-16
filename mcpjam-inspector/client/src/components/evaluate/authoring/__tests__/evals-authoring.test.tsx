import { render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { EvalsAuthoring } from "../evals-authoring";
import type { ScenarioHead } from "../authoring-api";
const PROJECT_ID = "k5700000000000000000000000a";

function CurrentPath() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}

const mocks = vi.hoisted(() => ({
  enabled: true as boolean | undefined,
  read: vi.fn(),
  scenarioStatus: "Exhausted",
  heads: [] as ScenarioHead[],
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreview: () => mocks.enabled,
}));
vi.mock("@/lib/app-navigation", () => ({ useAppNavigate: () => vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    mocks.read(getFunctionName(ref)),
  usePaginatedQuery: () => ({
    results: mocks.heads,
    status: mocks.scenarioStatus,
  }),
}));
beforeEach(() => {
  mocks.read.mockReset();
  mocks.enabled = true;
  mocks.scenarioStatus = "Exhausted";
  mocks.heads = [];
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
});
it.each(["LoadingMore", "Exhausted"])(
  "keeps persona actions available and waits for all scenario heads before creating: %s",
  (status) => {
    mocks.scenarioStatus = status;
    mocks.read.mockImplementation((name: string) => {
      if (name === "personas:listPersonas")
        return [
          {
            _id: "persona",
            personaId: "jules",
            name: "Jules",
            role: "Travel planner",
            notes: "Synthetic",
          },
        ];
      if (name === "journeys:listJourneysByProject")
        return [{ _id: "goal", personaRefId: "persona", goal: "Find a hotel" }];
      return [];
    });
    render(
      <MemoryRouter>
        <EvalsAuthoring projectId={PROJECT_ID} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Find a hotel")).toBeVisible();
    expect(screen.getByRole("button", { name: "New goal" })).toBeEnabled();
    if (status === "Exhausted")
      expect(
        screen.getByRole("button", { name: "New journey" }),
      ).toBeEnabled();
    else
      expect(
        screen.getByRole("button", { name: "New journey" }),
      ).toBeDisabled();
  },
);
it("shows multiple journeys under their goal without mixing another goal's journeys", () => {
  mocks.read.mockImplementation((name: string) => {
    if (name === "personas:listPersonas")
      return [
        {
          _id: "persona",
          personaId: "jules",
          name: "Jules",
          role: "Travel planner",
          notes: "Synthetic",
        },
      ];
    if (name === "journeys:listJourneysByProject")
      return [{ _id: "goal", personaRefId: "persona", goal: "Find a hotel" }];
    return [];
  });
  mocks.heads = [
    {
      scenarioId: "s1",
      journeyId: "goal",
      revisionId: "r1",
      revision: 1,
      title: "Business trip",
    },
    {
      scenarioId: "s2",
      journeyId: "goal",
      revisionId: "r2",
      revision: 2,
      title: "Family holiday",
    },
    {
      scenarioId: "s3",
      journeyId: "other-goal",
      revisionId: "r3",
      revision: 1,
      title: "Unrelated journey",
    },
  ];
  render(
    <MemoryRouter>
      <EvalsAuthoring projectId={PROJECT_ID} />
    </MemoryRouter>,
  );
  expect(screen.getByText("2 saved journeys")).toBeVisible();
  expect(screen.getByRole("button", { name: /Business trip/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /Family holiday/ })).toBeVisible();
  expect(screen.queryByText("Unrelated journey")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New journey" })).toBeEnabled();
});
it.each([false, undefined])(
  "does not read private authoring data until member and Preview checks explicitly pass: %s",
  (enabled) => {
    mocks.enabled = enabled;
    render(
      <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/evaluate/preview`]}>
        <EvalsAuthoring projectId={PROJECT_ID} />
        <CurrentPath />
      </MemoryRouter>,
    );
    expect(mocks.read).not.toHaveBeenCalled();
    expect(screen.getByTestId("path").textContent).toBe(
      `/p/${PROJECT_ID}/evaluate${enabled === false ? "" : "/preview"}`,
    );
  },
);
it("keeps the unpublished candidate off unless its private build gate is enabled", () => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "false");
  render(
    <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/evaluate/preview`]}>
      <EvalsAuthoring projectId={PROJECT_ID} />
      <CurrentPath />
    </MemoryRouter>,
  );
  expect(screen.getByTestId("path").textContent).toBe(
    `/p/${PROJECT_ID}/evaluate`,
  );
  expect(mocks.read).not.toHaveBeenCalled();
});
it("offers a dedicated Personas page with the real creation action", () => {
  mocks.read.mockReturnValue([]);
  render(
    <MemoryRouter initialEntries={["/evaluate/preview/personas"]}>
      <EvalsAuthoring projectId={PROJECT_ID} />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "Personas" })).toBeVisible();
  expect(
    screen.getByRole("navigation", { name: "Evals Preview" }),
  ).toBeVisible();
  expect(screen.getAllByRole("button", { name: "New persona" })).toHaveLength(
    1,
  );
});
