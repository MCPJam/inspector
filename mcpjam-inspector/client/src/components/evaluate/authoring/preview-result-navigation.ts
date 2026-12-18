import { buildEvaluatePath } from "@/lib/app-navigation";

export function previewRunPath(suiteId: string, runId: string, from?: "runs" | { caseKey: string; iterationId: string }) {
  const resultPage = typeof from === "object" ? from : undefined;
  return `${buildEvaluatePath({ type: "run-detail", suiteId, runId, resultPage })}?previewTab=benchmarks&benchmark=${encodeURIComponent(suiteId)}${from === "runs" ? "&from=runs" : ""}`;
}

export function isBenchmarkOrigin(origin: ReturnType<typeof previewResultOrigin> | undefined) {
  return origin?.search.startsWith("previewTab=benchmarks&") === true;
}

export function previewResultOrigin(search: string, suiteId: string) {
  const params = new URLSearchParams(search);
  if (
    params.get("previewTab") === "benchmarks" &&
    params.get("benchmark") === suiteId
  ) {
    const runs = params.get("from") === "runs";
    return {
      path: `/evaluate/preview?benchmark=${encodeURIComponent(suiteId)}${runs ? "&tab=runs" : ""}`,
      label: "Back to Benchmark",
      search: `previewTab=benchmarks&benchmark=${encodeURIComponent(suiteId)}${runs ? "&from=runs" : ""}`,
    };
  }
  const climb = params.get("climb");
  if (
    params.get("previewTab") === "experiments" &&
    climb &&
    /^[a-zA-Z0-9_-]+$/.test(climb)
  )
    return {
      path: `/evaluate/preview?tab=experiments&climb=${encodeURIComponent(climb)}`,
      label: "Back to Climb",
      search: `previewTab=experiments&climb=${encodeURIComponent(climb)}`,
    };
  return null;
}

export function withPreviewResultOrigin(
  path: string,
  origin: NonNullable<ReturnType<typeof previewResultOrigin>>,
  tabSearch?: string,
) {
  const [pathname, search = ""] = path.split("?");
  const params = new URLSearchParams(search);
  new URLSearchParams(origin.search).forEach((value, key) =>
    params.set(key, value),
  );
  if (tabSearch && params.get("previewTab") === "benchmarks") {
    const current = new URLSearchParams(tabSearch);
    if (current.has("findingId")) {
      params.set("findingId", current.get("findingId")!);
      if (current.has("decidedAt")) {
        params.set("decidedAt", current.get("decidedAt")!);
      }
    }
  }
  return `${pathname}?${params}`;
}
