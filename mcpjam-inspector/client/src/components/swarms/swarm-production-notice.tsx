import { severityStyles } from "@/components/ui/error-card";
import { cn } from "@/lib/utils";

export function SwarmProductionNotice({
  "data-testid": testId,
}: {
  "data-testid": string;
}) {
  const { icon: Info, iconClass } = severityStyles("info");
  return (
    <p
      className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"
      data-testid={testId}
    >
      <Info aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", iconClass)} />
      <span>
        Use a development or staging server. Agents can write or delete data.
      </span>
    </p>
  );
}
