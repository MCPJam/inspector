import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryRouter,
  RouterProvider,
  useSearchParams,
} from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRouteReactContext } from "@/lib/app-route-context";
import { LegacyProjectRouteNormalizer } from "@/components/routing/legacy-project-route-normalizer";
import { ProjectRouteBoundary } from "@/components/routing/project-route-boundary";
import { PreviewExperimentsPanel } from "@/components/evaluate/authoring/preview-experiments-panel";
import { ClimbsRoute } from "../ClimbsRoute";

const A = "k5700000000000000000000000a";
const B = "k5700000000000000000000000b";
const access = vi.hoisted(() => ({
  climbs: vi.fn<() => boolean | undefined>(),
  preview: vi.fn(),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => true,
}));
vi.mock("@/hooks/use-soft-query", () => ({ useSoftQuery: access.preview }));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: access.climbs,
}));
vi.mock("../ClimbList", () => ({
  ClimbList: ({ preview }: { preview?: boolean }) =>
    preview ? "Experiments" : "Legacy list",
}));
vi.mock("../ClimbPage", () => ({
  ClimbPage: ({
    linkMockId,
    climbId,
    onLinkDone,
    preview,
  }: {
    linkMockId?: string;
    climbId: string;
    onLinkDone: () => void;
    preview?: boolean;
  }) => (
    <button onClick={onLinkDone}>
      {preview ? "Preview" : "Legacy"} {climbId} {linkMockId}
    </button>
  ),
}));

function Experiments() {
  const [params] = useSearchParams();
  return (
    <PreviewExperimentsPanel
      suiteId="s1"
      projectId={B}
      climbId={params.get("climb") ?? undefined}
    />
  );
}

function open(path: string, overrides: Record<string, unknown> = {}) {
  const router = createMemoryRouter(
    [
      { path: "/previous", element: "Previous" },
      {
        path: "/climbs/:climbId?",
        element: (
          <LegacyProjectRouteNormalizer>
            <ClimbsRoute />
          </LegacyProjectRouteNormalizer>
        ),
      },
      {
        path: "/p/:projectId",
        element: <ProjectRouteBoundary />,
        children: [
          { path: "climbs/:climbId?", element: <ClimbsRoute /> },
          { path: "evaluate/preview", element: <Experiments /> },
          { path: "servers", element: "Servers" },
        ],
      },
    ],
    { initialEntries: ["/previous", path] },
  );
  const view = (context: Record<string, unknown>) => (
    <AppRouteReactContext.Provider
      value={{
        isAuthenticated: true,
        activeProjectId: B,
        convexProjectId: B,
        projectRouteState: { status: "ready" },
        ...context,
      }}
    >
      <RouterProvider router={router} />
    </AppRouteReactContext.Provider>
  );
  const { rerender } = render(view(overrides));
  return { router, update: (context = {}) => rerender(view(context)) };
}

beforeEach(() => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  access.climbs.mockReturnValue(true);
  access.preview.mockReset().mockReturnValue({ data: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it("waits for the linked project, replaces the agent link and drops only signIn on dismissal", async () => {
  const { router, update } = open(
    `/climbs/c1?signIn=m%2B1&project=${B}&ref=a&tab=coverage&goal=g&climb=c2#detail`,
    {
      activeProjectId: A,
      convexProjectId: A,
      projectRouteState: { status: "resolving" },
    },
  );
  expect(access.preview).not.toHaveBeenCalled();
  update();
  expect(
    await screen.findByRole("button", { name: "Preview c1 m+1" }),
  ).toBeVisible();
  expect(access.preview).toHaveBeenCalledWith(
    "featureAvailability:getProjectEvalsPreview",
    { projectId: B },
  );
  expect(router.state.location).toMatchObject({
    pathname: `/p/${B}/evaluate/preview`,
    search: "?tab=experiments&climb=c1&signIn=m%2B1&ref=a",
    hash: "#detail",
  });
  fireEvent.click(screen.getByRole("button"));
  expect(router.state.location.search).toBe("?tab=experiments&climb=c1&ref=a");
  expect(router.state.location.hash).toBe("#detail");
  await act(() => router.navigate(-1));
  expect(screen.getByText("Previous")).toBeVisible();
});

it("waits for both gates and billing before replacing a list shortcut", async () => {
  access.climbs.mockReturnValue(undefined);
  const { router, update } = open(`/p/${B}/climbs?climb=ignored`);
  expect(screen.queryByText("Legacy list")).toBeNull();
  access.climbs.mockReturnValue(true);
  access.preview.mockReturnValue({ data: undefined });
  update();
  expect(screen.queryByText("Legacy list")).toBeNull();
  access.preview.mockReturnValue({ data: true });
  update({ evalsBillingPending: true });
  expect(router.state.location.pathname).toBe(`/p/${B}/climbs`);
  update();
  expect(await screen.findByText("Experiments")).toBeVisible();
  expect(router.state.location.search).toBe("?tab=experiments");
});

it.each(["build", "project", "billing"])(
  "keeps sign-in on the legacy page with Preview disabled by %s",
  (gate) => {
    if (gate === "build")
      vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "false");
    if (gate === "project") access.preview.mockReturnValue({ data: false });
    open(`/p/${B}/climbs/c1?signIn=m`, {
      evalsBillingDenied: gate === "billing",
    });
    expect(screen.getByRole("button", { name: "Legacy c1 m" })).toBeVisible();
  },
);

it("keeps the project-scoped redirect when Climb is disabled", async () => {
  access.climbs.mockReturnValue(false);
  const { router } = open(`/p/${B}/climbs/c1`);
  expect(await screen.findByText("Servers")).toBeVisible();
  expect(router.state.location.pathname).toBe(`/p/${B}/servers`);
});
