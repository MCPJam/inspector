import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { track } from "@/lib/analytics";
import { useEvalNavPageViewed } from "../use-eval-nav-page-viewed";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const views = () =>
  vi
    .mocked(track)
    .mock.calls.filter(([event]) => event === "eval_nav_page_viewed");

type Props = Parameters<typeof useEvalNavPageViewed>[0];
const landing = (tab: "suites" | "runs", enabled = true): Props => ({
  enabled,
  viewKey: `project-1:${tab}`,
  page: "evaluate",
  tab,
  projectId: "project-1",
});

describe("useEvalNavPageViewed", () => {
  afterEach(() => vi.mocked(track).mockClear());

  it("sends one view per key with ids only", () => {
    const { rerender } = renderHook(
      (props: Props) => useEvalNavPageViewed(props),
      { initialProps: landing("suites") },
    );
    rerender(landing("suites"));
    rerender(landing("runs"));
    expect(views()).toEqual([
      [
        "eval_nav_page_viewed",
        {
          location: "evaluate_tab",
          page: "evaluate",
          tab: "suites",
          ui: "nav",
          project_id: "project-1",
        },
      ],
      [
        "eval_nav_page_viewed",
        {
          location: "evaluate_tab",
          page: "evaluate",
          tab: "runs",
          ui: "nav",
          project_id: "project-1",
        },
      ],
    ]);
  });

  it("waits for the page and counts again after leaving it", () => {
    const { rerender } = renderHook(
      (props: Props) => useEvalNavPageViewed(props),
      { initialProps: landing("suites", false) },
    );
    expect(views()).toHaveLength(0);
    rerender(landing("suites"));
    rerender(landing("suites", false));
    rerender(landing("suites"));
    expect(views()).toHaveLength(2);
  });
});
