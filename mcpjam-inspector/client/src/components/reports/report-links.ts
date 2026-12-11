/** Where a report's product links open, inside the report's project. */
import { useCallback } from "react";
import type { EvaluationReportLink } from "@mcpjam/sdk/contract";
import {
  buildConformanceRunPath,
  buildHostsPath,
  buildProjectEnvironmentPath,
  buildProjectServerPath,
  buildSessionsPath,
  buildSwarmPath,
  useAppNavigate,
} from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";

/** Where a product link goes, or null for a kind with no page. */
export type ReportLinkResolver = (link: EvaluationReportLink) => {
  href: string;
  open: () => void;
} | null;

/** The page a link opens, or null for a kind with no page of its own. */
export function reportLinkPath(
  link: EvaluationReportLink,
  projectId: string,
): string | null {
  switch (link.kind) {
    case "server":
      return buildProjectPath(projectId, buildProjectServerPath(link.id));
    case "swarm_run":
      return buildProjectPath(projectId, buildSwarmPath(link.id));
    case "session":
      return buildSessionsPath({ session: link.id, project: projectId });
    case "conformance_run":
      return buildConformanceRunPath(link.id, projectId);
    case "client":
      return buildProjectPath(projectId, buildHostsPath(link.id));
    case "environment":
      return buildProjectPath(projectId, buildProjectEnvironmentPath(link.id));
    default:
      return null;
  }
}

export function useReportLinkResolver(projectId: string): ReportLinkResolver {
  const navigate = useAppNavigate();
  return useCallback(
    (link) => {
      const href = reportLinkPath(link, projectId);
      return href
        ? { href, open: () => navigate(href, { unscoped: true }) }
        : null;
    },
    [navigate, projectId],
  );
}
