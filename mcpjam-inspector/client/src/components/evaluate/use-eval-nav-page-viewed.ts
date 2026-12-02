/**
 * eval_nav_page_viewed for the new Evals pages, once per `viewKey` while the
 * page shows. Props carry ids and fixed words only, never suite names, so
 * views can be compared page by page.
 */
import { useEffect, useRef } from "react";
import { track } from "@/lib/analytics";

export function useEvalNavPageViewed({
  enabled,
  viewKey,
  page,
  tab,
  projectId,
}: {
  /** The new page is showing: its flag is on and nothing gates it. */
  enabled: boolean;
  /** A new key is a new view; re-renders and a flag that resolves late are not. */
  viewKey: string;
  page: "suite" | "evaluate";
  tab: string | null;
  projectId: string | null;
}): void {
  const counted = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) {
      counted.current = null;
      return;
    }
    if (counted.current === viewKey) return;
    counted.current = viewKey;
    track("eval_nav_page_viewed", {
      location: "evaluate_tab",
      page,
      tab,
      ui: "nav",
      project_id: projectId,
    });
  }, [enabled, viewKey, page, tab, projectId]);
}
