/** eval_nav_page_viewed for the new Suite page, once per suite while it shows. */
import { useEvalNavPageViewed } from "../use-eval-nav-page-viewed";

export function useSuitePageViewed({
  enabled,
  projectId,
  suiteId,
}: {
  /** The new Suite page is showing (`eval-suite-results-page` is on). */
  enabled: boolean;
  projectId: string | null;
  suiteId: string;
}): void {
  useEvalNavPageViewed({
    enabled,
    viewKey: suiteId,
    page: "suite",
    tab: null,
    projectId,
  });
}
