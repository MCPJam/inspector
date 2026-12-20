import { Sparkles } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";

export function SwarmModelPill({ label, title }: { label: string; title?: string }) {
  return (
    <Badge variant="outline" className="h-6 min-w-0 max-w-full gap-1 rounded-full bg-popover font-normal text-popover-foreground" title={title ?? label}>
      <Sparkles aria-hidden className="shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
    </Badge>
  );
}
