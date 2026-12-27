import { useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Copy, History } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { JsonEditor } from "@/components/ui/json-editor";
import { copyToClipboard } from "@/lib/clipboard";
import type {
  EventsFeedEntryView,
  EventsSubscriptionView,
} from "@/shared/events-api";
import { EntryFlags } from "./EventsFeedPanel";
import { formatTime, logicalIdOf } from "./event-utils";
import type { EventsFeedStatus } from "./use-events-feed";

function Payload({
  data,
  onCopyStart,
}: {
  data: NonNullable<EventsFeedEntryView["data"]>;
  onCopyStart: () => void;
}) {
  const [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    onCopyStart();
    try {
      const copied = await copyToClipboard(JSON.stringify(data, null, 2));
      setCopyFailed(!copied);
      if (copied) toast.success("Payload copied");
    } catch {
      setCopyFailed(true);
    }
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border bg-muted/40 px-3 py-1">
        <span>Event payload</span>
        <Button type="button" variant="ghost" size="sm" onClick={copy}>
          <Copy />
          Copy payload
        </Button>
      </div>
      {copyFailed ? (
        <div className="space-y-2 p-3">
          <p role="alert">
            Couldn't copy the payload. Select the JSON and copy it manually.
          </p>
          <Textarea
            aria-label="Payload JSON"
            readOnly
            className="max-h-80 font-mono"
            value={JSON.stringify(data, null, 2)}
          />
        </div>
      ) : (
        <div className="max-h-80 overflow-auto">
          <JsonEditor
            value={data}
            viewOnly
            collapsible
            defaultExpandDepth={2}
            height="100%"
            className="p-3"
          />
        </div>
      )}
    </>
  );
}

function Arrival({
  entry,
  latest,
}: {
  entry: EventsFeedEntryView;
  latest: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const received = new Date(entry.receivedAt).toLocaleTimeString([], {
    hour12: false,
  });
  return (
    <Collapsible asChild open={expanded ?? latest} onOpenChange={setExpanded}>
      <li className="relative before:absolute before:bottom-0 before:left-2 @sm:before:left-20 before:top-0 before:border-l before:border-border first:before:top-6 last:before:h-6 only:before:hidden">
        <CollapsibleTrigger className="group flex min-h-12 w-full items-center py-2 text-left">
          <span
            className="order-1 ml-2 shrink-0 @sm:order-none @sm:ml-0 @sm:w-20 text-[11px] tabular-nums text-muted-foreground"
            title={formatTime(entry.receivedAt)}
          >
            {received}
          </span>
          <span className="relative ml-1 @sm:-ml-1 mr-4 size-2 shrink-0 rounded-full border-2 border-background bg-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="break-all font-mono">
              {entry.name ?? entry.kind}
            </span>
            <span className="max-w-full truncate text-muted-foreground">
              {entry.eventId ?? "#" + entry.seq}
            </span>
            <EntryFlags entry={entry} />
          </span>
          <ChevronRight className="order-2 ml-2 size-4 shrink-0 group-data-[state=open]:rotate-90" />
        </CollapsibleTrigger>
        {entry.error && (
          <p className="break-words pb-2 pl-7 text-destructive @sm:pl-25">
            {entry.error.code}: {entry.error.message}
          </p>
        )}
        <CollapsibleContent className="pb-4 pl-7 @sm:pl-25">
          <div className="overflow-hidden rounded-md border border-border bg-card text-card-foreground">
            {entry.data === undefined ? (
              <p className="p-3">No payload received.</p>
            ) : (
              <Payload
                data={entry.data}
                onCopyStart={() => setExpanded(true)}
              />
            )}
            <div className="flex flex-wrap justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
              {entry.eventId && (
                <span className="break-all">
                  Event ID{" "}
                  <code className="text-card-foreground">{entry.eventId}</code>
                </span>
              )}
              <span>Received {formatTime(entry.receivedAt)}</span>
            </div>
          </div>
        </CollapsibleContent>
      </li>
    </Collapsible>
  );
}

function emptyMessage(
  status: EventsFeedStatus,
  subscription: EventsSubscriptionView,
) {
  if (status === "error" || status === "reconnecting") return null;
  if (status === "connecting" || status === "idle") return "Loading events…";
  if (subscription.desiredState === "paused")
    return "No events in the loaded history. Resume to receive events.";
  return "No events for this subscription in the loaded history.";
}

export function SubscriptionTimeline({
  subscription,
  entries,
  status,
  hasGaps,
}: {
  subscription: EventsSubscriptionView;
  entries: EventsFeedEntryView[];
  status: EventsFeedStatus;
  hasGaps: boolean;
}) {
  const id = logicalIdOf(subscription);
  const incomplete =
    hasGaps ||
    entries.some(
      (entry) => entry.logicalSubscriptionId === id && entry.kind === "gap",
    );
  const events = entries
    .filter(
      (entry) =>
        entry.logicalSubscriptionId === id &&
        (entry.kind === "event" || entry.kind === "quarantined"),
    )
    .sort((a, b) => b.seq - a.seq);
  return (
    <section className="@container space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">Recent events</h3>
        <span className="rounded-md border border-border px-1.5">
          {events.length}
        </span>
        <span className="ml-auto text-muted-foreground">Newest first</span>
      </div>
      {events.length ? (
        <ol aria-label="Recent events">
          {events.map((entry, i) => (
            <Arrival key={entry.seq} entry={entry} latest={i === 0} />
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground">
          {emptyMessage(status, subscription)}
        </p>
      )}
      {(incomplete || events.length > 0) && (
        <p className="flex items-center gap-2 text-muted-foreground">
          <History className="size-3.5 shrink-0" />
          {incomplete
            ? "Some entries are no longer available."
            : `Showing ${events.length} ${events.length === 1 ? "event" : "events"} from the loaded history.`}
        </p>
      )}
    </section>
  );
}
