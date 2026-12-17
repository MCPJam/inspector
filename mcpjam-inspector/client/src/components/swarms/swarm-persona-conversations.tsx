import { useRef, useState } from "react";
import { usePaginatedQuery } from "convex/react";
import {
  makeFunctionReference,
  type PaginationOptions,
  type PaginationResult,
} from "convex/server";
import { ChevronRight } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@mcpjam/design-system/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { ShareUsageThreadDetail } from "@/components/connection/share-usage/ShareUsageThreadDetail";
import { modelLabelForSession } from "@/components/connection/share-usage/session-client-model";
import { buildSwarmPath } from "@/lib/app-navigation";
import { SWARM_QUERIES, type JourneySessionRow } from "@/lib/swarm-api";
import { JourneyHostLogoMark } from "./journey-host-logo";
import { SwarmFilters } from "./swarm-filters";
import { lifecycleChip } from "./swarm-verdict-presentation";

const conversationsQuery = makeFunctionReference<
  "query",
  {
    personaRefId: string;
    includeConversation: boolean;
    paginationOpts: PaginationOptions;
  },
  PaginationResult<JourneySessionRow>
>(SWARM_QUERIES.listSessionsByPersona);

const all = "all";
const unknown = "Unknown";
const statusStyles = new Map([
  ["completed", "bg-success/15 text-success"],
  ["failed", "bg-destructive/15 text-destructive"],
]);
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export function SwarmPersonaConversations({
  personaRefId,
  personaName,
  journeys,
  hosts,
}: {
  personaRefId: string;
  personaName: string;
  journeys: ReadonlyArray<{ _id: string; goal: string }>;
  hosts: ReadonlyArray<{
    hostId: string;
    name: string;
    hostStyle?: string | null;
  }>;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    conversationsQuery,
    { personaRefId, includeConversation: true },
    { initialNumItems: 25 },
  );
  const [clientFilter, setClientFilter] = useState(all);
  const [statusFilter, setStatusFilter] = useState(all);
  const [selectedId, setSelectedId] = useState<string>();
  const [actionMenuContainer, setActionMenuContainer] = useState<HTMLDivElement | null>(null);
  const sessionTrigger = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const goalNames = new Map(
    journeys.map((journey) => [journey._id, journey.goal]),
  );
  const hostById = new Map(hosts.map((host) => [host.hostId, host]));
  const rows = results.map((row) => {
    const host = hostById.get(row.hostId);
    const lifecycle = row.verdict?.lifecycle;
    const status = lifecycle === "ran" ? "Completed" : lifecycle === "broke" ? "Failed"
      : lifecycle ? lifecycleChip(lifecycle).label : (row.status ?? unknown).replaceAll("_", " ");
    return {
      row,
      goal: row.conversation?.goal || goalNames.get(row.journeyRefId ?? "") || "Swarm conversation",
      client: row.conversation?.clientName || host?.name || unknown,
      hostStyle: row.conversation?.hostStyle ?? host?.hostStyle,
      server: row.conversation?.serverNames?.join(", ") || "—",
      model: modelLabelForSession(row.modelId ?? row.conversation?.modelId),
      status: status.charAt(0).toUpperCase() + status.slice(1).toLowerCase(),
      date: dateFormat.format(row.startedAt),
    };
  });
  const clients = [...new Set(rows.map(({ client }) => client))];
  const statuses = [...new Set(rows.map(({ status }) => status))];
  const visible = rows.filter(
    (item) =>
      (clientFilter === all || `value:${item.client}` === clientFilter) &&
      (statusFilter === all || `value:${item.status}` === statusFilter),
  );
  const selected = rows.find(({ row }) => row.id === selectedId);
  const filters = [
    { label: "Client filter", placeholder: "All clients", value: clientFilter, set: setClientFilter, options: clients },
    { label: "Status filter", placeholder: "Any status", value: statusFilter, set: setStatusFilter, options: statuses },
  ];

  return (
    <section aria-labelledby="swarm-persona-conversations-heading">
      <div className="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3
          ref={listHeading}
          tabIndex={-1}
          id="swarm-persona-conversations-heading"
          className="text-base font-semibold"
        >
          Conversations
        </h3>
        <div className="ml-auto">
          <SwarmFilters activeCount={filters.filter(({ value }) => value !== all).length}>
            {filters.map(({ label, placeholder, value, set, options }) => (
              <Select key={label} value={value} onValueChange={set}>
                <SelectTrigger aria-label={label} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value={all}>{placeholder}</SelectItem>
                  {options.map((option) => (
                    <SelectItem key={option} value={`value:${option}`}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ))}
          </SwarmFilters>
        </div>
      </div>
      {visible.length ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card [&>[data-slot=table-container]]:max-h-[30rem]">
          <Table aria-label="Persona conversations" className="min-w-[52rem] table-fixed text-[13px]">
            <TableHeader className="sticky top-0 z-10 bg-card [&_th]:h-9 [&_th]:bg-muted/60 [&_th]:px-4.5 [&_th]:text-[11px] [&_th]:font-semibold [&_th]:tracking-[0.06em] [&_th]:uppercase">
              <TableRow className="border-border/60 hover:bg-transparent">
                {["Goal", "Server", "Client", "Model", "Status"].map((label) => (
                  <TableHead key={label} scope="col" className={label === "Goal" ? "w-[26%]" : undefined}>{label}</TableHead>
                ))}
                <TableHead scope="col" className="w-36">Date</TableHead>
                <TableHead className="w-12"><span className="sr-only">Open session</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="bg-popover text-muted-foreground [&_td]:px-4.5">
              {visible.map((item) => (
                <TableRow key={item.row.id} className="relative border-border/60 hover:bg-muted/30 has-focus-visible:bg-muted/30">
                  <TableCell className="h-[3.25rem]">
                    <button
                      type="button"
                      className="block w-full text-left font-semibold text-foreground after:absolute after:inset-0 after:cursor-pointer focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                      onClick={(event) => {
                        sessionTrigger.current = event.currentTarget;
                        setSelectedId(item.row.id);
                      }}
                      aria-description={`${item.client}, ${item.date}`}
                    >
                      <span className="block truncate">{item.goal}</span>
                    </button>
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{item.server}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      <JourneyHostLogoMark label={item.client} hostStyle={item.hostStyle} />
                      <span className="truncate">{item.client}</span>
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{item.model ?? "—"}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className={`rounded-sm text-[11px] font-semibold tracking-[0.06em] uppercase ${statusStyles.get(item.status.toLowerCase()) ?? "text-muted-foreground"}`}>
                      {item.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{item.date}</TableCell>
                  <TableCell><ChevronRight aria-hidden="true" className="size-3.5" /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p role="status" className="py-6 text-sm text-muted-foreground">
          {status === "LoadingFirstPage"
            ? "Loading conversations…"
            : clientFilter !== all || statusFilter !== all
              ? "No matching conversations in loaded results."
              : "No conversations for this persona yet."}
        </p>
      )}
      {(status === "CanLoadMore" || status === "LoadingMore") && (
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={status === "LoadingMore"}
          onClick={() => loadMore(25)}
        >
          {status === "LoadingMore" ? "Loading…" : "Load more"}
        </Button>
      )}
      <Sheet
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelectedId(undefined);
        }}
      >
        {selected && (
          <SheetContent
            className="w-full gap-0 p-0 sm:max-w-3xl"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const trigger = sessionTrigger.current;
              if (trigger?.isConnected) trigger.focus();
              else listHeading.current?.focus();
            }}
          >
            <SheetHeader className="max-h-[30dvh] shrink-0 overflow-y-auto border-b border-border/40 pr-20">
              <SheetTitle className="[overflow-wrap:anywhere]">{selected.goal}</SheetTitle>
              <SheetDescription>
                {personaName} · {selected.client}{selected.model && ` / ${selected.model}`} · {selected.date}
              </SheetDescription>
            </SheetHeader>
            <div ref={setActionMenuContainer} className="absolute right-10 top-2" />
            <div className="min-h-0 flex-1">
              <ShareUsageThreadDetail
                threadId={selected.row.id}
                serverAvailability={selected.row.serverAvailability}
                hideHeader
                actionMenuContainer={actionMenuContainer}
                shareTarget={
                  selected.row.journeyRunId
                    ? {
                        projectId: selected.row.projectId,
                        resourceType: "swarm session",
                        resourceName: `${personaName} session`,
                        path: buildSwarmPath(selected.row.journeyRunId, {
                          tab: "sessions",
                          session: selected.row.id,
                        }),
                      }
                    : null
                }
                hideInternalScreenshotCalls
                promote={
                  selected.row.projectId
                    ? { projectId: selected.row.projectId, canPromote: true }
                    : undefined
                }
              />
            </div>
          </SheetContent>
        )}
      </Sheet>
    </section>
  );
}
