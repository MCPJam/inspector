import { Link, useLocation, useSearchParams } from "react-router";
import { Boxes, Layers, Target, Users } from "lucide-react";
import {
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useSoftQuery } from "@/hooks/use-soft-query";
import type { usePreviewNavigation } from "@/hooks/useEvalsPreview";
import { buildProjectPath } from "@/lib/project-route";

export function usePreviewBenchmarks(projectId: string | null) {
  return useSoftQuery<Array<{ id: string; name: string }>>(
    "journeys:listCoverageBenchmarks",
    projectId ? { projectId } : "skip",
  );
}

export function PreviewNavigation({
  projectId,
  access,
}: {
  projectId: string;
  access: ReturnType<typeof usePreviewNavigation>;
}) {
  if (access.preview !== true) return null;
  return <ProjectLinks projectId={projectId} />;
}

function ProjectLinks({ projectId }: { projectId: string }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const { data } = usePreviewBenchmarks(projectId);
  const personas = pathname.endsWith("/personas");
  const coverage = !personas && params.get("tab") === "coverage";
  const benchmark = !personas && !coverage ? params.get("benchmark") : null;
  function entry(
    label: string,
    suffix: string,
    Icon: typeof Boxes,
    active: boolean,
  ) {
    return (
      <SidebarMenuSubItem key={suffix}>
        <SidebarMenuSubButton asChild isActive={active}>
          <Link
            to={buildProjectPath(projectId, "/evaluate/preview" + suffix)}
            aria-current={active ? "page" : undefined}
            title={label}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          >
            <Icon />
            <span>{label}</span>
          </Link>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
    );
  }
  return (
    <nav aria-label="Evals Preview">
      <SidebarMenuSub className="mr-0 pr-0">
        <SidebarMenuSubItem className="px-2 py-1 text-xs text-muted-foreground">
          Project
        </SidebarMenuSubItem>
        {entry("Benchmarks", "", Boxes, !personas && !coverage && !benchmark)}
        {entry("Personas", "/personas", Users, personas)}
        {entry("Coverage", "?tab=coverage", Target, coverage)}
        {!!data?.length && (
          <SidebarMenuSubItem className="px-2 pt-2 text-xs text-muted-foreground">
            Benchmarks
          </SidebarMenuSubItem>
        )}
        {data?.map(({ id, name }) =>
          entry(
            name,
            "?benchmark=" + encodeURIComponent(id),
            Layers,
            benchmark === id,
          ),
        )}
      </SidebarMenuSub>
    </nav>
  );
}

/** Editor links retain their panel's filters and origin without accepting a return URL. */
export function previewEditorSearch(
  search: URLSearchParams,
  goalId: string,
  revisionId?: string,
) {
  const next = new URLSearchParams(search);
  next.set("goal", goalId);
  if (revisionId) next.set("revision", revisionId);
  else next.delete("revision");
  return next;
}

export function previewPanelSearch(search: URLSearchParams) {
  const next = new URLSearchParams(search);
  next.delete("goal");
  next.delete("revision");
  next.delete("case");
  return next;
}