import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useVerifiedPreviewResultOrigin } from "../use-preview-result-origin";
const projectId = "k5700000000000000000000000a";
const state = vi.hoisted(() => ({
  enabled: true as boolean | undefined,
  climbs: true as boolean | undefined,
  pathname: "",
  search: "",
}));
vi.mock("@/lib/app-navigation", () => ({
  useCurrentLocationParts: () => state,
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreviewStatus: () => ({ enabled: state.enabled }),
}));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: () => state.climbs,
}));
const suite = { _id: "b1", projectId };
beforeEach(() => {
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
  state.enabled = true;
  state.climbs = true;
  state.pathname = `/p/${projectId}/evaluate/suite/b1/runs/run1`;
  state.search = "?previewTab=benchmarks&benchmark=b1";
});
it("restores verified Benchmark origin on reload", () => {
  expect(
    renderHook(() => useVerifiedPreviewResultOrigin({ projectId, suite }))
      .result.current?.path,
  ).toBe("/evaluate/preview?benchmark=b1");
});
it.each([undefined, false])(
  "withholds Preview UI without resolved access: %s",
  (enabled) => {
    state.enabled = enabled;
    expect(
      renderHook(() => useVerifiedPreviewResultOrigin({ projectId, suite }))
        .result.current,
    ).toBeNull();
  },
);
it("withholds origin after project change or when the build gate is off", () => {
  expect(
    renderHook(() =>
      useVerifiedPreviewResultOrigin({ projectId: "other", suite }),
    ).result.current,
  ).toBeNull();
  state.pathname = "/evaluate/suite/b1/runs/run1";
  expect(
    renderHook(() => useVerifiedPreviewResultOrigin({ projectId, suite }))
      .result.current,
  ).toBeNull();
  state.pathname = `/p/${projectId}/evaluate/suite/b1/runs/run1`;
  vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "false");
  expect(
    renderHook(() => useVerifiedPreviewResultOrigin({ projectId, suite }))
      .result.current,
  ).toBeNull();
});
it.each([undefined, false, true])(
  "requires both an available panel and resolved Climb gate for Experiments: %s",
  (climbs) => {
    state.climbs = climbs;
    state.search = "?previewTab=experiments&climb=c1";
    expect(
      renderHook(() => useVerifiedPreviewResultOrigin({ projectId, suite }))
        .result.current,
    ).toBeNull();
    const result = renderHook(() =>
      useVerifiedPreviewResultOrigin({
        projectId,
        suite,
        experimentsAvailable: true,
      }),
    ).result.current;
    expect(!!result).toBe(climbs === true);
  },
);
