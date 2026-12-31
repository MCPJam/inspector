import { useId, useMemo } from "react";
import { Webhook } from "lucide-react";
import type { Tool } from "@modelcontextprotocol/client";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import { MAX_REPLAY_LIMIT } from "@mcpjam/sdk/browser";
import { Combobox } from "@/components/ui/combobox";
import type { EventDescriptorView } from "@/shared/events-api";
import {
  eventsInModes,
  type DeliveryModeKey,
  type InputNeeds,
  type ModeDraft,
} from "./events-conformance-draft";
import { modeLabels } from "./events-check-selection";
import { EventsModeTriggerFields, type PostControls } from "./EventsModeTriggerFields";
import { SchemaOrJsonArgsField } from "./SchemaOrJsonArgsField";

export interface EventsModeCheckCardProps {
  modes: readonly DeliveryModeKey[];
  draft: ModeDraft;
  post?: PostControls;
  showTrigger?: boolean;
  /** The check asks for an event and arguments the caller may not use. */
  namesOffLimits?: boolean;
  /** The check needs all its boxes: only the user knows the replay limit. */
  takesReplayLimit?: boolean;
  /** What is still missing, shown in red. */
  needs?: InputNeeds;
  catalogStatus: "loading" | "ready" | "error";
  catalogEvents: readonly EventDescriptorView[];
  serverTools: readonly Tool[];
  onChange: (patch: Partial<ModeDraft>) => void;
}

/** With no event chosen, the check takes one that needs no arguments. */
const AUTOMATIC_EVENT = "Automatic";
const NO_EVENT = "None";

export function EventsModeCheckCard({
  modes,
  draft,
  post,
  showTrigger = true,
  namesOffLimits = false,
  takesReplayLimit = false,
  needs,
  catalogStatus,
  catalogEvents,
  serverTools,
  onChange,
}: EventsModeCheckCardProps) {
  const modeEvents = useMemo(
    () => eventsInModes(catalogEvents, modes),
    [catalogEvents, modes],
  );
  const selectedDescriptor = modeEvents.find(
    (event) => event.name === draft.eventName,
  );
  const id = useId();
  const unset = namesOffLimits
    ? NO_EVENT
    : takesReplayLimit
      ? "Choose an event"
      : AUTOMATIC_EVENT;
  const eventLabel = namesOffLimits ? "Off-limits event" : "Event";
  // With no events to choose from, the picker itself says why.
  const eventNeed = modeEvents.length ? needs?.event : undefined;

  return (
    <div
      className="space-y-4 rounded-lg border border-border bg-card p-4 text-xs"
      data-testid={`conformance-events-mode-card-${modes.join("-")}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="flex items-center gap-2 text-sm font-semibold text-card-foreground"
          data-testid="conformance-events-auto-mode"
        >
          {modes.length === 1 && modes[0] === "webhook" && (
            <Webhook aria-hidden="true" className="size-4 text-primary" />
          )}
          {modeLabels(modes)}
        </span>
      </div>

      <div className="space-y-3">
        <div className="space-y-1">
          <span className="text-xs font-medium text-card-foreground">
            {eventLabel}
          </span>
          <Combobox
            aria-label={eventLabel}
            aria-invalid={Boolean(eventNeed)}
            aria-describedby={eventNeed && `${id}-event`}
            className={`h-8 w-full text-xs ${takesReplayLimit && !draft.eventName ? "text-muted-foreground" : ""}`}
            items={[
              ...(takesReplayLimit ? [] : [{ value: "", label: unset }]),
              ...modeEvents.map(({ name, description }) => ({
                value: name,
                label: name,
                description,
              })),
            ]}
            value={draft.eventName}
            disabled={!modeEvents.length}
            placeholder={
              catalogStatus === "loading"
                ? "Loading events…"
                : catalogStatus === "error"
                  ? "Couldn't load events. Reload to try again."
                  : !modeEvents.length
                    ? "No compatible events"
                    : unset
            }
            searchPlaceholder="Search events..."
            emptyMessage="No matching events"
            onValueChange={(eventName) => {
              if (eventName !== draft.eventName) {
                onChange({ eventName, argumentsJson: "" });
              }
            }}
          />
          <FieldError id={`${id}-event`} className="text-xs">
            {eventNeed}
          </FieldError>
          {namesOffLimits && (
            <p className="text-xs text-muted-foreground">
              Choose an event and arguments this connection has no permission
              to subscribe to. The check is skipped until you do.
            </p>
          )}
        </div>

        {draft.eventName.trim() && (
          <SchemaOrJsonArgsField
            key={draft.eventName}
            label={
              namesOffLimits ? "Off-limits arguments" : "Subscription arguments"
            }
            schema={
              selectedDescriptor?.inputSchema as
                Record<string, unknown> | undefined
            }
            valueJson={draft.argumentsJson}
            onChangeJson={(argumentsJson) => onChange({ argumentsJson })}
          />
        )}

        {takesReplayLimit && (
          <div className="space-y-1">
            <span className="text-xs font-medium text-card-foreground">
              Replay limit
            </span>
            <p id={`${id}-help`} className="text-xs text-muted-foreground">
              The most missed events your server sends when a client comes back.
            </p>
            <Input
              type="number"
              min={1}
              max={MAX_REPLAY_LIMIT}
              aria-label="Replay limit"
              aria-invalid={Boolean(needs?.limit)}
              aria-describedby={`${id}-help${needs?.limit ? ` ${id}-limit` : ""}`}
              value={draft.replayLimit}
              onChange={(e) => onChange({ replayLimit: e.target.value })}
              className="h-8 text-xs"
            />
            <FieldError id={`${id}-limit`} className="text-xs">
              {needs?.limit}
            </FieldError>
          </div>
        )}

        {showTrigger && (takesReplayLimit || draft.eventName.trim()) && (
          <EventsModeTriggerFields
            label={modeLabels(modes)}
            post={post}
            draft={draft}
            serverTools={serverTools}
            onChange={onChange}
            canWait={!takesReplayLimit}
            need={needs?.trigger}
          />
        )}
      </div>
    </div>
  );
}
