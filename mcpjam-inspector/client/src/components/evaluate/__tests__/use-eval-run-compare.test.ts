import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { fetchEvalRunCompare } from "@/lib/apis/eval-run-compare-api";
import { useEvalRunCompare } from "../use-eval-run-compare";

vi.mock("@/lib/apis/eval-run-compare-api", () => ({
  fetchEvalRunCompare: vi.fn(() => new Promise<never>(() => {})),
}));

it("skips automatic and explicit pair reads for rounds but compares the ordinary mock", () => {
  const run = {
    _id: "ordinary",
    suiteId: "suite",
    createdBy: "owner",
    runNumber: 4,
    configRevision: "r",
    configSnapshot: { tests: [], environment: { servers: ["mock"] } },
    status: "completed" as const,
    source: "ui" as const,
    createdAt: 1,
  };
  const { rerender } = renderHook(
    ({ kind, baseRunId }: { kind?: string; baseRunId?: string }) =>
      useEvalRunCompare({
        projectId: "project",
        enabled: true,
        run: kind ? { ...run, _id: kind, experimentOrigin: { kind } } : run,
        baseRunId,
      }),
    { initialProps: { kind: "baseline" } },
  );
  rerender({ kind: "change", baseRunId: "original" });
  expect(fetchEvalRunCompare).not.toHaveBeenCalled();
  rerender({ baseRunId: "original" });
  expect(fetchEvalRunCompare).toHaveBeenCalledOnce();
});
