import type { ComponentProps } from "react";
import { ToolsTab } from "@/components/ToolsTab";

type Props = ComponentProps<typeof ToolsTab> & { projectId: string | null };

export function ProjectScopedToolsTab({ projectId, ...props }: Props) {
  return <ToolsTab key={projectId ?? "local"} {...props} />;
}
