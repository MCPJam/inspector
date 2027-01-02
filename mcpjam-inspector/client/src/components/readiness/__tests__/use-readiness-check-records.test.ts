import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useResultHistory } from "../use-readiness-check-records";

const api = vi.hoisted(() => ({
  getHostedReadinessReport: vi.fn(),
  listServerReadinessRuns: vi.fn(),
}));
vi.mock("@/lib/apis/directory-readiness-api", () => api);

const pending = vi.hoisted(() => ({ version: false, plugin: false }));
vi.mock("@/hooks/usePluginImportApi", () => {
  const a = {
    pluginId: "a",
    displayName: "Package A",
    versions: [{ pluginVersionId: "a_v1" }, { pluginVersionId: "a_v2", declaredVersion: "2.0.0" }],
  };
  const b = { pluginId: "b", displayName: "Package B", versions: [{ pluginVersionId: "b_v1" }] };
  const packages = [a, b];
  return {
    usePluginVersion: (id?: string) => pending.version ? undefined :
      packages.flatMap(({ pluginId, versions }) =>
        versions.map((version) => ({ ...version, pluginId })),
      ).find(({ pluginVersionId }) => pluginVersionId === id),
    useProjectPlugin: (id?: string) => pending.plugin ? undefined :
      packages.find(({ pluginId }) => pluginId === id),
  };
});

it("compares versions of the displayed ChatGPT run's package only", async () => {
  const completed = { status: "completed", submissionId: "sub_1" };
  api.listServerReadinessRuns.mockResolvedValue([
    { ...completed, id: "current", pluginVersionId: "a_v2", updatedAt: 3 },
    { ...completed, id: "same_package", pluginVersionId: "a_v1", updatedAt: 2 },
    { ...completed, id: "other_package", pluginVersionId: "b_v1", updatedAt: 1 },
    { ...completed, status: "failed", id: "failed_package_b", pluginVersionId: "b_v1", updatedAt: 4 },
  ]);
  const findings = [] as const;
  api.getHostedReadinessReport.mockResolvedValue({ findings });

  const packages = [{ pluginId: "a" }, { pluginId: "b" }];
  const { result, rerender } = renderHook(
    (id) => useResultHistory("project", "server", "openai", "sub_1", id, packages),
    { initialProps: "current" },
  );
  await waitFor(() =>
    expect(result.current).toEqual({
      checkedAt: 3,
      gradedPackage: { id: "a", name: "Package A", version: "2.0.0" },
      original: findings,
    }),
  );
  expect(api.getHostedReadinessReport).toHaveBeenCalledExactlyOnceWith(
    "same_package",
    expect.any(AbortSignal),
    "project",
  );

  rerender("other_package");
  await waitFor(() => expect(result.current).toEqual({
    checkedAt: 1, gradedPackage: { id: "b", name: "Package B" },
  }));
  rerender("failed_package_b");
  await waitFor(() => expect(result.current?.unavailable).toBe(true));
  expect(result.current?.gradedPackage).toBeUndefined();
  expect(api.getHostedReadinessReport).toHaveBeenCalledTimes(1);
});

it("waits for package lookups before reporting a failed baseline read", async () => {
  api.getHostedReadinessReport.mockReset();
  api.getHostedReadinessReport.mockRejectedValue(new Error("Report read failed"));
  const completed = { status: "completed", submissionId: "sub_1" };
  const runs = Promise.withResolvers<object[]>();
  api.listServerReadinessRuns.mockReturnValue(runs.promise);
  const packages = [{ pluginId: "a" }];
  pending.version = true;
  pending.plugin = true;
  try {
    const { result, rerender } = renderHook(() =>
      useResultHistory("project", "server", "openai", "sub_1", "current", packages),
    );
    await act(async () => {
      runs.resolve([
        { ...completed, id: "current", pluginVersionId: "a_v2", updatedAt: 3 },
        { ...completed, id: "original", pluginVersionId: "a_v1", updatedAt: 2 },
      ]);
    });
    expect(result.current).toBeUndefined();
    pending.version = false;
    rerender();
    expect(result.current).toBeUndefined();
    expect(api.getHostedReadinessReport).not.toHaveBeenCalled();
    pending.plugin = false;
    rerender();
    await waitFor(() =>
      expect(result.current).toEqual({
        checkedAt: 3,
        gradedPackage: { id: "a", name: "Package A", version: "2.0.0" },
        unavailable: true,
      }),
    );
  } finally {
    pending.version = false;
    pending.plugin = false;
  }
});
