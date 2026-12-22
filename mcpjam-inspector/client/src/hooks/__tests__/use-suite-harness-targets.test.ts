import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  suiteClientHostIds,
  useSuiteHarnessTargets,
} from "../use-suite-harness-targets";

const softState = vi.hoisted(() => ({
  result: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQueries: (requests: Record<string, unknown>) =>
    requests.result ? { result: softState.result } : {},
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [],
}));
vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostHarnessTargets: () => ({}),
}));

describe("suiteClientHostIds", () => {
  it("reads an attachment suite's clients", () => {
    expect(
      suiteClientHostIds({
        hostAttachments: [{ namedHostId: "a" }, { namedHostId: "b" }],
      }),
    ).toEqual(["a", "b"]);
  });

  it("reads an environment suite's clients from its environments", () => {
    expect(
      suiteClientHostIds(
        {
          environmentIds: ["env-1", "env-2", "env-missing"],
          hostAttachments: [{ namedHostId: "ignored" }],
        },
        [
          { environmentId: "env-1", hostId: "a" },
          { environmentId: "env-2", hostId: "a" },
        ],
      ),
    ).toEqual(["a"]);
  });

  it("has no clients before the suite loads", () => {
    expect(suiteClientHostIds(undefined)).toEqual([]);
  });
});

describe("useSuiteHarnessTargets", () => {
  it("returns empty targets without throwing when getTestSuite fails", () => {
    softState.result = new Error("Suite not found or unauthorized");
    const { result } = renderHook(() =>
      useSuiteHarnessTargets("project-1", "suite-deleted"),
    );
    expect(result.current).toEqual([]);
  });
});
