import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useResultHistory } from "../use-readiness-check-records";

const api = vi.hoisted(() => ({
  getHostedReadinessReport: vi.fn(),
  listServerReadinessRuns: vi.fn(),
}));
vi.mock("@/lib/apis/directory-readiness-api", () => api);

it("compares ChatGPT runs across versions of the selected package only", async () => {
  const completed = { status: "completed", submissionId: "sub_1" };
  api.listServerReadinessRuns.mockResolvedValue([
    { ...completed, id: "current", pluginVersionId: "a_v2", updatedAt: 3 },
    { ...completed, id: "same_package", pluginVersionId: "a_v1", updatedAt: 2 },
    { ...completed, id: "other_package", pluginVersionId: "b_v1", updatedAt: 1 },
  ]);
  const findings = [] as const;
  api.getHostedReadinessReport.mockResolvedValue({ findings });

  const { result, rerender } = renderHook(
    (versions) =>
      useResultHistory("project", "server", "openai", "sub_1", "current", versions),
    { initialProps: [{ pluginVersionId: "a_v1" }, { pluginVersionId: "a_v2" }] },
  );
  await waitFor(() =>
    expect(result.current).toEqual({ checkedAt: 3, original: findings }),
  );
  expect(api.getHostedReadinessReport).toHaveBeenCalledExactlyOnceWith(
    "same_package",
    expect.any(AbortSignal),
    "project",
  );

  rerender([{ pluginVersionId: "new_package_v1" }]);
  await waitFor(() => expect(result.current).toEqual({ unavailable: true }));
  expect(api.getHostedReadinessReport).toHaveBeenCalledTimes(1);
});
