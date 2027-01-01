import { describe, expect, it } from "vitest";
import {
  previewResultOrigin,
  previewRunPath,
  withPreviewResultOrigin,
} from "../preview-result-navigation";

describe("Preview result URL origin", () => {
  it("returns a history result to the same Benchmark's Runs tab", () => {
    const path = previewRunPath("suite1", "run1", "runs");
    expect(previewResultOrigin(path.split("?")[1], "suite1")?.path).toBe(
      "/evaluate/preview?benchmark=suite1&tab=runs",
    );
  });
  it("reopens the exact Benchmark and preserves its origin while switching review tabs", () => {
    const path = previewRunPath("suite1", "run1");
    expect(path).toContain("/runs/run1?previewTab=benchmarks&benchmark=suite1");
    const origin = previewResultOrigin(path.split("?")[1], "suite1");
    expect(origin?.path).toBe("/evaluate/preview?benchmark=suite1");
    const review = withPreviewResultOrigin(
      "/evaluate/suite/suite1/runs/run1?view=review",
      origin!,
    );
    expect(new URLSearchParams(review.split("?")[1]).get("view")).toBe(
      "review",
    );
    expect(previewResultOrigin(review.split("?")[1], "suite1")).toEqual(origin);
  });
  it("keeps only the linked decision when switching tabs on the same run", () => {
    const path = previewRunPath("suite1", "run1").split("?")[0];
    const search = "?previewTab=benchmarks&benchmark=suite1&findingId=f1&decidedAt=42&extra=drop";
    const origin = previewResultOrigin(search, "suite1")!;
    const results = withPreviewResultOrigin(path, origin, search);
    const review = withPreviewResultOrigin(
      path + "?view=review",
      origin,
      results.split("?")[1],
    );
    expect(review).toBe(
      path + "?view=review&previewTab=benchmarks&benchmark=suite1&findingId=f1&decidedAt=42",
    );
    expect(withPreviewResultOrigin("/other", origin)).not.toContain("findingId");
  });
  it("accepts the agreed Experiments origin without trusting a return URL", () => {
    expect(
      previewResultOrigin(
        "?previewTab=experiments&climb=c1&returnTo=https://evil.example",
        "suite1",
      ),
    ).toMatchObject({
      path: "/evaluate/preview?tab=experiments&climb=c1",
      label: "Back to Climb",
    });
    expect(
      previewResultOrigin(
        "?previewTab=experiments&climb=https://evil.example",
        "suite1",
      ),
    ).toBeNull();
  });
  it.each([
    "",
    "?previewTab=unknown",
    "?previewTab=benchmarks&benchmark=other",
    "?benchmark=suite1",
    "?previewTab=experiments",
  ])("keeps ordinary or mismatched routes ordinary: %s", (search) => {
    expect(previewResultOrigin(search, "suite1")).toBeNull();
  });
});
