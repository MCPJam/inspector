import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSuiteWebAccounts, useWebAccounts } from "../use-web-accounts";

const state = vi.hoisted(() => ({
  queries: [] as unknown[],
  list: undefined as unknown[] | undefined,
  softResult: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: (_query: unknown, args: unknown) => {
    state.queries.push(args);
    return args === "skip" ? undefined : state.list;
  },
  useQueries: (requests: Record<string, { args: unknown }>) => {
    if (!requests.result) return {};
    state.queries.push(requests.result.args);
    return { result: state.softResult };
  },
}));
vi.mock("@/hooks/useWebClientsEnabled", () => ({
  useWebClientsEnabled: () => true,
}));
vi.mock("@/hooks/useProjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProjects")>()),
  useCanManageProjectClients: () => ({ canManage: true, isLoading: false }),
}));

describe("useWebAccounts", () => {
  beforeEach(() => {
    state.queries = [];
    state.list = undefined;
    state.softResult = undefined;
  });

  it("waits for the list of a project it asks about", () => {
    const { result } = renderHook(() => useWebAccounts("project-1", "claude"));
    expect(state.queries).toContainEqual({ projectId: "project-1" });
    expect(result.current.loaded).toBe(false);
  });

  it("settles on no accounts for a project it can't ask about", () => {
    // A local project's id; the list is never asked, so it never arrives.
    const { result } = renderHook(() =>
      useWebAccounts("local_project", "claude"),
    );
    expect(state.queries.every((args) => args === "skip")).toBe(true);
    expect(result.current).toMatchObject({ accounts: [], loaded: true });
  });
});

describe("useSuiteWebAccounts", () => {
  beforeEach(() => {
    state.queries = [];
    state.list = [];
    state.softResult = undefined;
  });

  it("settles without throwing when the suite choices query fails after suite deletion", () => {
    state.softResult = new Error("Suite not found or unauthorized");
    const { result } = renderHook(() =>
      useSuiteWebAccounts("suite-deleted", "project-1"),
    );
    expect(result.current).toEqual({
      accounts: [],
      selections: [],
      selectionsLoaded: true,
    });
  });
});
