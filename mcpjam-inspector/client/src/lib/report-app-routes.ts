import type { AppRouteEntry } from "./app-routes";

/** The Reports screens: a project's report list and one report's page. */
export const REPORT_APP_ROUTES: readonly AppRouteEntry[] = [
  { path: "reports", kind: "screen", surfaceId: "reports", scope: "project" },
  {
    path: "reports/:reportId",
    kind: "screen",
    surfaceId: "reports",
    scope: "project",
  },
];
