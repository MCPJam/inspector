import { useRef, useState, type ReactNode } from "react";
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
import { buildSwarmSessionPath } from "@/lib/app-navigation";
import { getShareableAppOrigin } from "@/lib/scenario-session";
import { SWARM_QUERIES, type JourneySessionRow } from "@/lib/swarm-api";
import { JourneyHostLogoMark } from "./journey-host-logo";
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
const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function ConversationFilter({
  label,
  placeholder,
  value,
  onChange,
  children,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="h-8 max-w-44 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={all}>{placeholder}</SelectItem>
        {children}
      </SelectContent>
    </Select>
  );
}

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
  const sessionTrigger = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const goalNames = new Map(
    journeys.map((journey) => [journey._id, journey.goal]),
  );
  const hostById = new Map(hosts.map((host) => [host.hostId, host]));
  const rows = results.map((row) => {
    const host = hostById.get(row.hostId);
    const client = row.conversation?.clientName || host?.name || unknown;
    return {
      row,
      goal:
        row.conversation?.goal ||
        goalNames.get(row.journeyRefId ?? "") ||
        "Swarm conversation",
      client,
      hostStyle: row.conversation?.hostStyle ?? host?.hostStyle,
      server: row.conversation?.serverNames?.join(", ") || "—",
      model:
        modelLabelForSession(row.modelId ?? row.conversation?.modelId) ?? "—",
      status: row.verdict
        ? lifecycleChip(row.verdict.lifecycle).label
        : (row.status ?? unknown),
      date: dateFormat.format(row.startedAt),
    };
  });
  const clients = [...new Set(rows.map(({ client }) => client))];
  const statuses = [...new Set(rows.map((item) => item.status))];
  const visible = rows.filter(
    (item) =>
      (clientFilter === all || `client:${item.client}` === clientFilter) &&
      (statusFilter === all || item.status === statusFilter),
  );
  const selected = rows.find(({ row }) => row.id === selectedId);

  return (
    <section aria-labelledby="swarm-persona-conversations-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3
          ref={listHeading}
          tabIndex={-1}
          id="swarm-persona-conversations-heading"
          className="text-sm font-semibold"
        >
          Conversations
        </h3>
        <div className="flex flex-wrap gap-2">
          <ConversationFilter
            label="Client filter"
            placeholder="All clients"
            value={clientFilter}
            onChange={setClientFilter}
          >
            {clients.map((client) => (
              <SelectItem key={client} value={`client:${client}`}>
                {client}
              </SelectItem>
            ))}
          </ConversationFilter>
          <ConversationFilter
            label="Status filter"
            placeholder="Any status"
            value={statusFilter}
            onChange={setStatusFilter}
          >
            {statuses.map((value) => (
              <SelectItem key={value} value={value} className="capitalize">
                {value.replaceAll("_", " ")}
              </SelectItem>
            ))}
          </ConversationFilter>
        </div>
      </div>
      {visible.length ? (
        <Table aria-label="Persona conversations">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Goal</TableHead>
              <TableHead scope="col">Server</TableHead>
              <TableHead scope="col">Client</TableHead>
              <TableHead scope="col">Model</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">Started</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((item) => (
              <TableRow key={item.row.id}>
                <TableCell className="min-w-40 whitespace-normal">
                  <Button
                    variant="ghost"
                    className="h-auto max-w-full justify-start px-1 text-left whitespace-normal"
                    onClick={(event) => {
                      sessionTrigger.current = event.currentTarget;
                      setSelectedId(item.row.id);
                    }}
                    aria-description={`${item.client}, ${item.date}`}
                  >
                    <span className="[overflow-wrap:anywhere]">
                      {item.goal}
                    </span>
                    <ChevronRight className="text-muted-foreground" />
                  </Button>
                </TableCell>
                <TableCell className="max-w-48 whitespace-normal [overflow-wrap:anywhere]">
                  {item.server}
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5">
                    <JourneyHostLogoMark
                      label={item.client}
                      hostStyle={item.hostStyle}
                    />
                    {item.client}
                  </span>
                </TableCell>
                <TableCell>{item.model}</TableCell>
                <TableCell>
                  <Badge variant="secondary" className="capitalize">
                    {item.status.replaceAll("_", " ")}
                  </Badge>
                </TableCell>
                <TableCell>
                  <time dateTime={new Date(item.row.startedAt).toISOString()}>
                    {item.date}
                  </time>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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
            <SheetHeader className="border-b border-border/40 pr-12">
              <SheetTitle className="[overflow-wrap:anywhere]">
                {selected.goal}
              </SheetTitle>
              <SheetDescription>
                {personaName} · {selected.client} · {selected.date}
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1">
              <ShareUsageThreadDetail
                key={selected.row.id}
                threadId={selected.row.id}
                sessionLink={
                  selected.row.journeyRunId && selected.row.hostId
                    ? `${getShareableAppOrigin()}${buildSwarmSessionPath({
                        personaRefId,
                        runId: selected.row.journeyRunId,
                        hostId: selected.row.hostId,
                        threadId: selected.row.id,
                      })}`
                    : undefined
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
