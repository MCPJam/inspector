import { ScrollArea } from "@mcpjam/design-system/scroll-area";
import { modelLabelForSession } from "@/components/connection/share-usage/session-client-model";
import type { SwarmSessionRunGroup } from "@/lib/swarm-api";
import { cn } from "@/lib/utils";
import { JourneyHostLogoMark } from "./journey-host-logo";
import { SwarmModelPill } from "./swarm-model-pill";
import { openingMessagePreview } from "./swarm-session-conversation-row";
import { SwarmPersonaPill, type SwarmPersonaIdentity } from "./swarm-persona-pill";

const runDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function swarmSessionRunLabel(
  group: SwarmSessionRunGroup,
  runLabels?: ReadonlyMap<string, string>,
  goalLabels?: ReadonlyMap<string, string>,
) {
  if (!group.runId) return "Ungrouped sessions";
  for (const row of group.rows) {
    const goal = (row.journeyRefId && goalLabels?.get(row.journeyRefId))
      || row.conversation?.goal.trim();
    if (goal) return goal;
  }
  return runLabels?.get(group.runId)
    || group.rows.map(openingMessagePreview).find(Boolean)
    || "Swarm run";
}

export function SwarmSessionRunSummary({
  group,
  personas,
  hostNames,
}: {
  group: SwarmSessionRunGroup;
  personas: readonly SwarmPersonaIdentity[];
  hostNames: ReadonlyMap<string, string>;
}) {
  const row = group.rows[0];
  const persona = personas.find((item) => item._id === row?.personaRefId);
  const personaName = persona?.name ?? row?.personaLabel ?? row?.visitorDisplayName;
  const clients = new Map<string, { label: string; hostStyle?: string }>();
  const modelIds = new Set<string>();
  for (const session of group.rows) {
    const label = session.conversation?.clientName || hostNames.get(session.hostId);
    if (label) clients.set(label, { label, hostStyle: session.conversation?.hostStyle });
    const modelId = session.modelId || session.conversation?.modelId;
    if (modelId) modelIds.add(modelId);
  }
  const clientNames = [...clients.keys()].join(", ");
  const modelLabels = [...modelIds].map((id) => modelLabelForSession(id) ?? id);

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {group.runId && personaName && <SwarmPersonaPill name={personaName} persona={persona} />}
      {clients.size > 0 && (
        <span
          role="img"
          aria-label={clientNames}
          title={clientNames}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-background px-1.5 py-0.5"
        >
          {[...clients.values()].slice(0, 3).map(({ label, hostStyle }) => (
            <JourneyHostLogoMark key={label} label={label} hostStyle={hostStyle} />
          ))}
          {clients.size > 3 && <span>+{clients.size - 3}</span>}
        </span>
      )}
      {modelLabels.length > 0 && (
        <SwarmModelPill
          label={modelLabels.length === 1 ? modelLabels[0] : `${modelLabels.length} models`}
          title={modelLabels.join(", ")}
        />
      )}
    </span>
  );
}

export function SwarmSessionRunTime({ timestamp }: { timestamp: number }) {
  return (
    <time className="text-xs text-muted-foreground" dateTime={new Date(timestamp).toISOString()}>
      {runDate.format(timestamp)}
    </time>
  );
}

export function SwarmSessionsRunHistory({
  groups,
  activeGroup,
  labelFor,
  personas,
  hostNames,
  onSelect,
}: {
  groups: SwarmSessionRunGroup[];
  activeGroup?: SwarmSessionRunGroup;
  labelFor: (group: SwarmSessionRunGroup) => string;
  personas: readonly SwarmPersonaIdentity[];
  hostNames: ReadonlyMap<string, string>;
  onSelect: (group: SwarmSessionRunGroup) => void;
}) {
  return (
    <aside aria-label="Session history" className="flex h-full min-h-0 flex-col bg-card">
      <div className="border-b px-4 py-3">
        <h2 className="text-sm font-semibold">Session history</h2>
      </div>
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
        {groups.map((group) => {
          const selected = group === activeGroup;
          return (
            <button
              key={group.runId ?? "ungrouped"}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(group)}
              className={cn(
                "flex w-full min-w-0 flex-col items-start gap-1.5 border-b px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                selected ? "bg-primary/10" : "hover:bg-muted/50",
              )}
            >
              <span className="line-clamp-2 text-sm font-medium break-words">
                {labelFor(group)}
              </span>
              <SwarmSessionRunSummary group={group} personas={personas} hostNames={hostNames} />
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <SwarmSessionRunTime timestamp={group.latestActivityAt} />
                <span>{group.rows.length} {group.rows.length === 1 ? "session" : "sessions"}</span>
              </span>
            </button>
          );
        })}
      </ScrollArea>
    </aside>
  );
}
