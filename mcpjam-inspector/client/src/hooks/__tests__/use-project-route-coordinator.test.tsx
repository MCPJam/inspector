import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { useProjectRouteCoordinator } from "../use-project-route-coordinator";
import { track } from "@/lib/analytics";
import {
  readPendingAccessRequest,
  readSentRequests,
  rememberSentRequest,
  savePendingAccessRequest,
  sha256HexClient,
} from "@/components/access-requests/pending-access-request";

vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
  getAnalyticsAnonymousId: vi.fn(() => null),
}));

const A = "k5700000000000000000000000a";
const B = "k5700000000000000000000000b";

function wrapperFor(initialPath: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[initialPath]}>{children}</MemoryRouter>
    );
  };
}

type Input = Parameters<typeof useProjectRouteCoordinator>[0];

function inputFor(overrides: Partial<Input> = {}): Input {
  return {
    isAuthenticated: true,
    isAuthLoading: false,
    isLoadingRemoteProjects: false,
    projects: { [A]: {}, [B]: {} },
    allProjects: [
      { _id: A, organizationId: "org_a" },
      { _id: B, organizationId: "org_a" },
    ],
    activeProjectId: A,
    activeOrganizationId: "org_a",
    setActiveOrganizationId: vi.fn(),
    switchProject: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

/**
 * Same reason as the routing component tests: these wait on effect → switch →
 * re-render chains, and RTL's 1s default is an idle-machine assumption that a
 * contended CI shard does not honor.
 */
const RESOLUTION_TIMEOUT = { timeout: 5_000 } as const;

describe("useProjectRouteCoordinator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    // The history-driving test below leaves the window on a scoped path. Reset
    // it so isolation does not depend on every later test supplying a router.
    window.history.replaceState({}, "", "/");
  });

  it("is unscoped on a route with no project segment", () => {
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor()),
      {
        wrapper: wrapperFor("/settings"),
      },
    );
    expect(result.current).toEqual({ status: "unscoped" });
  });

  it("is ready when the URL already names the active project", () => {
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor()),
      {
        wrapper: wrapperFor(`/p/${A}/servers`),
      },
    );
    expect(result.current).toEqual({ status: "ready", projectId: A });
  });

  it("switches the active project to match the URL", async () => {
    const switchProject = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor({ switchProject })),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    expect(result.current.status).toBe("resolving");
    await waitFor(
      () => expect(switchProject).toHaveBeenCalledWith(B),
      RESOLUTION_TIMEOUT,
    );
  });

  it("fires one switch per requested project, not one per render", async () => {
    // The resolver returns a fresh effect object every render. An effect
    // keyed on that identity would re-fire the switch on every commit.
    const switchProject = vi.fn().mockResolvedValue(undefined);
    const input = inputFor({ switchProject });
    const { rerender } = renderHook(() => useProjectRouteCoordinator(input), {
      wrapper: wrapperFor(`/p/${B}/servers`),
    });
    rerender();
    rerender();
    await waitFor(
      () => expect(switchProject).toHaveBeenCalledTimes(1),
      RESOLUTION_TIMEOUT,
    );
  });

  it("does not re-fire when the switch callback's identity changes", async () => {
    // `handleSwitchProject` is a useCallback over the live server map, so its
    // identity churns. As an effect dependency it would re-run the switch on
    // every commit and spend the attempt budget while nothing about the route
    // had changed — leaving a perfectly good project URL reported as
    // unavailable.
    const calls: string[] = [];
    const { rerender, result } = renderHook(
      () =>
        useProjectRouteCoordinator(
          inputFor({
            // A brand new function every render.
            switchProject: async (id: string) => {
              calls.push(id);
            },
          }),
        ),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    for (let i = 0; i < 5; i += 1) rerender();
    await waitFor(() => expect(calls).toEqual([B]), RESOLUTION_TIMEOUT);
    expect(result.current.status).toBe("resolving");
  });

  it("switches organization first for a cross-organization URL", async () => {
    const setActiveOrganizationId = vi.fn();
    const switchProject = vi.fn().mockResolvedValue(undefined);
    renderHook(
      () =>
        useProjectRouteCoordinator(
          inputFor({
            projects: { [A]: {} },
            allProjects: [
              { _id: A, organizationId: "org_a" },
              { _id: B, organizationId: "org_b" },
            ],
            setActiveOrganizationId,
            switchProject,
          }),
        ),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    await waitFor(
      () => expect(setActiveOrganizationId).toHaveBeenCalledWith("org_b"),
      RESOLUTION_TIMEOUT,
    );
    // The project switch waits for the organization-filtered list to catch up.
    expect(switchProject).not.toHaveBeenCalled();
  });

  it("reports one generic inaccessible state and never switches", async () => {
    const switchProject = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () =>
        useProjectRouteCoordinator(
          inputFor({
            projects: { [A]: {} },
            allProjects: [{ _id: A, organizationId: "org_a" }],
            switchProject,
          }),
        ),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    expect(result.current).toEqual({
      status: "inaccessible",
      requestedProjectId: B,
      reason: "not-a-member",
    });
    expect(switchProject).not.toHaveBeenCalled();
    expect(vi.mocked(track)).toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.objectContaining({ reason: "not-a-member" }),
    );
  });

  it("records when an inaccessible route unexpectedly becomes ready", async () => {
    let input = inputFor({
      projects: { [A]: {} },
      allProjects: [{ _id: A, organizationId: "org_a" }],
    });
    const { rerender } = renderHook(() => useProjectRouteCoordinator(input), {
      wrapper: wrapperFor(`/p/${B}/servers`),
    });
    await waitFor(() =>
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_inaccessible",
        expect.objectContaining({ reason: "not-a-member" }),
      ),
    );

    input = inputFor({ activeProjectId: B });
    rerender();

    await waitFor(() =>
      expect(vi.mocked(track)).toHaveBeenCalledWith("project_route_recovered", {
        location: "project-route",
        cause: "late-ready",
      }),
    );
  });

  it("answers a malformed project id without waiting", () => {
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor({ isAuthLoading: true })),
      { wrapper: wrapperFor("/p/none/servers") },
    );
    expect(result.current).toEqual({
      status: "inaccessible",
      requestedProjectId: "none",
      reason: "malformed",
    });
  });

  it("reconciles continuously — an A → B navigation without a remount", async () => {
    // Back/Forward and in-app navigation both change the requested project
    // in place. The predecessor ran once per mount and would have missed both.
    const switchProject = vi.fn().mockResolvedValue(undefined);
    let path = `/p/${A}/servers`;
    const { result, rerender } = renderHook(
      ({ pathname }: { pathname: string }) => {
        // A fresh MemoryRouter per path would remount; instead drive the
        // window location the hook falls back to when no router is present.
        window.history.replaceState({}, "", pathname);
        return useProjectRouteCoordinator(inputFor({ switchProject }));
      },
      { initialProps: { pathname: path } },
    );
    expect(result.current).toEqual({ status: "ready", projectId: A });

    path = `/p/${B}/servers`;
    act(() => {
      window.history.pushState({}, "", path);
      // What Back/Forward does. The no-router fallback listens for exactly
      // this, which is why a location change is observed without a remount.
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    rerender({ pathname: path });
    await waitFor(
      () => expect(switchProject).toHaveBeenCalledWith(B),
      RESOLUTION_TIMEOUT,
    );
    expect(result.current.status).toBe("resolving");
  });

  it("keeps two tabs on two different projects", async () => {
    // Each hook instance reads its OWN location. Nothing ambient — no
    // persisted "last project", no module-level active id — is allowed to
    // make one tab's project decide the other's.
    const tabA = renderHook(
      () => useProjectRouteCoordinator(inputFor({ activeProjectId: A })),
      { wrapper: wrapperFor(`/p/${A}/servers`) },
    );
    const switchProject = vi.fn().mockResolvedValue(undefined);
    const tabB = renderHook(
      () =>
        useProjectRouteCoordinator(
          inputFor({ activeProjectId: B, switchProject }),
        ),
      { wrapper: wrapperFor(`/p/${B}/evals`) },
    );

    expect(tabA.result.current).toEqual({ status: "ready", projectId: A });
    expect(tabB.result.current).toEqual({ status: "ready", projectId: B });
    expect(switchProject).not.toHaveBeenCalled();

    tabA.rerender();
    tabB.rerender();
    expect(tabA.result.current).toEqual({ status: "ready", projectId: A });
    expect(tabB.result.current).toEqual({ status: "ready", projectId: B });
  });

  it("does not surface a rejected switch as a crash", async () => {
    // Rejects once, then never settles, so the hook has to swallow the
    // rejection, retry, and still be resolving. A switch that rejected every
    // time can hit the attempt cap between two polls of waitFor on a fast
    // machine; that path is the "keeps rejecting" test below.
    const switchProject = vi
      .fn()
      .mockRejectedValueOnce(new Error("nope"))
      .mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor({ switchProject })),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    await waitFor(
      () => expect(switchProject).toHaveBeenCalledTimes(2),
      RESOLUTION_TIMEOUT,
    );
    expect(result.current.status).toBe("resolving");
  });

  it("retries a switch that rejected for a transient reason", async () => {
    // A switch disconnects the current project's servers first, and that can
    // fail. Swallowing the rejection left the effect keyed on the same "switch
    // to B", so it never ran again: an accessible project spun until the
    // resolve budget expired and then reported itself unavailable.
    const switchProject = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue(undefined);
    renderHook(() => useProjectRouteCoordinator(inputFor({ switchProject })), {
      wrapper: wrapperFor(`/p/${B}/servers`),
    });
    await waitFor(
      () => expect(switchProject).toHaveBeenCalledTimes(2),
      RESOLUTION_TIMEOUT,
    );
  });

  it("gives up on a switch that keeps rejecting, rather than spinning", async () => {
    // The retry above is bounded by the attempt cap, so a persistent failure
    // reaches the same generic unavailable state a missing project does —
    // without waiting out the 15s resolve budget first.
    const switchProject = vi.fn().mockRejectedValue(new Error("persistent"));
    const { result } = renderHook(
      () => useProjectRouteCoordinator(inputFor({ switchProject })),
      { wrapper: wrapperFor(`/p/${B}/servers`) },
    );
    await waitFor(
      () =>
        expect(result.current).toEqual({
          status: "inaccessible",
          requestedProjectId: B,
          reason: "timed-out",
        }),
      RESOLUTION_TIMEOUT,
    );
    expect(vi.mocked(track)).toHaveBeenCalledWith(
      "project_route_inaccessible",
      expect.objectContaining({ reason: "timed-out" }),
    );
    // Bounded: the cap, not an unbounded retry loop.
    expect(switchProject.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("reports already_member when a signed-out resume lands on an accessible project", async () => {
    savePendingAccessRequest(A, "anon_before_signin");

    renderHook(
      () => useProjectRouteCoordinator(inputFor({ userId: "user_a" })),
      { wrapper: wrapperFor(`/p/${A}/servers`) },
    );

    await waitFor(() => {
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_access_request_resumed",
        expect.objectContaining({
          outcome: "already_member",
          project_id_hash: sha256HexClient(A),
          pre_signin_anon_id: "anon_before_signin",
        }),
      );
    });
    expect(readPendingAccessRequest(A)).toBeNull();
  });

  it("tags project_route_resolved with after_access_grant on reload for the requesting user only", async () => {
    rememberSentRequest(`user_a:${A}`);

    // User B opening the same project in the same browser must not claim
    // user A's grant or clear user A's remembered entry.
    const { unmount } = renderHook(
      () => useProjectRouteCoordinator(inputFor({ userId: "user_b" })),
      { wrapper: wrapperFor(`/p/${A}/servers`) },
    );

    await waitFor(() => {
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_resolved",
        expect.objectContaining({ outcome: "ready" }),
      );
    });
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      "project_route_resolved",
      expect.objectContaining({ after_access_grant: true }),
    );
    expect(readSentRequests()[`user_a:${A}`]).toBeTypeOf("number");
    unmount();

    vi.mocked(track).mockClear();

    // When user A opens the project, after_access_grant fires and clears their entry.
    renderHook(
      () => useProjectRouteCoordinator(inputFor({ userId: "user_a" })),
      { wrapper: wrapperFor(`/p/${A}/servers`) },
    );

    await waitFor(() => {
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_resolved",
        expect.objectContaining({
          outcome: "ready",
          after_access_grant: true,
          project_id_hash: sha256HexClient(A),
        }),
      );
    });
    expect(readSentRequests()[`user_a:${A}`]).toBeUndefined();
  });

  it("reports after_access_grant when access arrives while the inaccessible screen stays open", async () => {
    let currentInput = inputFor({
      userId: "user_a",
      projects: {},
      allProjects: [],
      activeProjectId: null,
    });

    const { rerender } = renderHook(
      () => useProjectRouteCoordinator(currentInput),
      { wrapper: wrapperFor(`/p/${A}/servers`) },
    );

    await waitFor(() => {
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_inaccessible",
        expect.objectContaining({ reason: "not-a-member", signed_in: true }),
      );
    });

    // Requester clicks Ask for access on the open page, then the owner grants access.
    rememberSentRequest(`user_a:${A}`);
    vi.mocked(track).mockClear();

    currentInput = inputFor({
      userId: "user_a",
      projects: { [A]: {} },
      allProjects: [{ _id: A, organizationId: "org_a" }],
      activeProjectId: A,
    });
    rerender();

    await waitFor(() => {
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_recovered",
        expect.objectContaining({ cause: "late-ready" }),
      );
      expect(vi.mocked(track)).toHaveBeenCalledWith(
        "project_route_resolved",
        expect.objectContaining({
          outcome: "ready",
          after_access_grant: true,
          project_id_hash: sha256HexClient(A),
        }),
      );
    });
    expect(readSentRequests()[`user_a:${A}`]).toBeUndefined();
  });
});
