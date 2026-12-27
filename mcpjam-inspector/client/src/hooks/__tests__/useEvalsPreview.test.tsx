import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useEvalsPreview, useEvalsPreviewStatus } from "../useEvalsPreview";

const mocks = vi.hoisted(() => ({
  useIsMemberActor: vi.fn<() => boolean | undefined>(),
  useQueries: vi.fn(),
}));

vi.mock("../use-is-member-actor", () => ({
  useIsMemberActor: mocks.useIsMemberActor,
}));
vi.mock("convex/react", () => ({ useQueries: mocks.useQueries }));
vi.mock("../useProjects", () => ({
  shouldQueryProjectId: (projectId: string) => !projectId.startsWith("local_"),
}));

describe("useEvalsPreview", () => {
  it("waits for the active project and stops offering preview after a switch or revocation", () => {
    const answers = new Map<string, boolean>([["enabled-project", true]]);
    mocks.useIsMemberActor.mockReturnValue(true);
    mocks.useQueries.mockImplementation(({ result }) => ({
      result: answers.get(result?.args.projectId),
    }));
    const { result, rerender } = renderHook(
      ({ projectId }) => useEvalsPreview(projectId),
      { initialProps: { projectId: "enabled-project" } },
    );

    expect(result.current).toBe(true);
    rerender({ projectId: "disabled-project" });
    expect(result.current).toBeUndefined();
    answers.set("disabled-project", false);
    rerender({ projectId: "disabled-project" });
    expect(result.current).toBe(false);
    answers.set("enabled-project", false);
    rerender({ projectId: "enabled-project" });
    expect(result.current).toBe(false);
  });

  it("fails closed on a query error and preserves the error for recovery; skips guest/local projects", () => {
    mocks.useIsMemberActor.mockReturnValue(true);
    mocks.useQueries.mockReturnValue({
      result: new Error("Function unavailable"),
    });
    const { result, rerender } = renderHook(
      ({ projectId }) => useEvalsPreviewStatus(projectId),
      { initialProps: { projectId: "enabled-project" } },
    );
    expect(result.current).toEqual({ enabled: false, error: new Error("Function unavailable") });
    rerender({ projectId: "local_project" });
    expect(mocks.useQueries).toHaveBeenLastCalledWith({});

    mocks.useIsMemberActor.mockReturnValue(false);
    rerender({ projectId: "enabled-project" });
    expect(mocks.useQueries).toHaveBeenLastCalledWith({});
    expect(result.current).toEqual({ enabled: false });
  });
});
