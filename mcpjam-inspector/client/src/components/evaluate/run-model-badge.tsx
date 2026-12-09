import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@mcpjam/design-system/cn";
import { Cpu } from "lucide-react";

export function RunModelBadge({
  model,
  className,
}: {
  model: string;
  className?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "max-w-full bg-card text-card-foreground [&>svg]:shrink-0",
        className,
      )}
      title={model}
    >
      <Cpu aria-hidden />
      <span className="truncate">{model}</span>
    </Badge>
  );
}
