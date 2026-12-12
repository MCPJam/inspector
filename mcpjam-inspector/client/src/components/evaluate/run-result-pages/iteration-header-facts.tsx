import { Badge } from "@mcpjam/design-system/badge";
import { Clock3, Cpu, Hash } from "lucide-react";
import { HostChip } from "@/components/hosts/host-chip";
import { resolveHostLogo } from "@/lib/host-logo";
import { usePreferencesStoreWithDefaults } from "@/stores/preferences/preferences-provider";
import { formatRelativeTime, formatRunId } from "../../evals/helpers";
import type { EvalIteration } from "../../evals/types";
import type { MatrixTarget } from "./result-page-links";

export function IterationHeaderFacts({
  iteration,
  target,
}: {
  iteration: EvalIteration;
  target: MatrixTarget;
}) {
  const theme = usePreferencesStoreWithDefaults((state) => state.themeMode);
  const logoSrc = resolveHostLogo(
    { name: target.client, hostStyle: target.run.client?.hostStyle },
    theme,
  );
  const timestamp =
    iteration.createdAt ?? iteration.startedAt ?? iteration.updatedAt;

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <HostChip
        name={target.client}
        logoSrc={logoSrc}
        className="max-w-full border-border bg-background text-sm shadow-none"
      />
      <Badge
        variant="outline"
        className="min-w-0 max-w-full bg-muted/40 text-sm [&>svg]:shrink-0"
        title={target.model}
      >
        <Cpu aria-hidden />
        <span className="truncate">{target.model}</span>
      </Badge>
      {timestamp ? (
        <span className="inline-flex items-center gap-1 text-sm text-foreground">
          <Clock3 className="size-3.5" aria-hidden />
          {formatRelativeTime(timestamp)}
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1 text-sm text-foreground">
        <Hash className="size-3.5" aria-hidden />
        <span className="sr-only">Iteration ID </span>
        {formatRunId(iteration._id)}
      </span>
    </span>
  );
}
