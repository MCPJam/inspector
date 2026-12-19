import { Badge } from "@mcpjam/design-system/badge";
import { cn } from "@/lib/utils";

/** Servers a run reached on its member's own machine (EFTW-139). */
export type RunLocalServers = {
  localServers?: ReadonlyArray<{ name: string; kind: "url" | "stdio" }>;
  ranAsName?: string;
};

export function isLocalRun(run: RunLocalServers): boolean {
  return (run.localServers?.length ?? 0) > 0;
}

/**
 * Says a run reached servers on a member's machine, and whose. It counts in
 * history like any run; the label keeps a reader from comparing it with runs
 * against the deployed server by accident.
 */
export function RunLocalBadge({
  run,
  className,
}: {
  run: RunLocalServers;
  className?: string;
}) {
  if (!isLocalRun(run)) return null;
  const member = run.ranAsName?.trim();
  const names = run.localServers!.map((server) => server.name).join(", ");
  return (
    <Badge
      variant="outline"
      title={`Ran against ${names} on ${member ? `${member}'s` : "a member's"} machine`}
      className={cn(
        "shrink-0 border-border bg-muted/50 px-1.5 py-0 text-[10px] font-normal uppercase tracking-wide text-muted-foreground",
        className,
      )}
    >
      {member ? `Local · ${member}` : "Local"}
    </Badge>
  );
}
