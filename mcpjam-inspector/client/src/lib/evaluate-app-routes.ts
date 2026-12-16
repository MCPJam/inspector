import type { AppRouteEntry } from "./app-routes";

export const EVALUATE_APP_ROUTES = [
  { path: "evaluate", kind: "screen", surfaceId: "evaluate", scope: "project" },
  {
    path: "evaluate/preview",
    kind: "screen",
    surfaceId: "evaluate",
    scope: "project",
  },
  {
    path: "evaluate/preview/personas",
    kind: "screen",
    surfaceId: "evaluate",
    scope: "project",
  },
] satisfies readonly AppRouteEntry[];
