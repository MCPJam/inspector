import { Badge } from "@mcpjam/design-system/badge";
import type { LucideIcon } from "lucide-react";

export function RunFact({
  icon: Icon,
  children,
}: {
  icon: LucideIcon;
  children: string;
}) {
  return (
    <Badge
      variant="outline"
      className="max-w-full gap-1.5 px-2.5 py-1 text-[13px] tabular-nums [&>svg]:size-3.5"
    >
      <Icon className="shrink-0 text-muted-foreground" aria-hidden />
      <span className="whitespace-normal [overflow-wrap:anywhere]">{children}</span>
    </Badge>
  );
}
