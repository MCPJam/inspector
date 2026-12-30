import { useMemo } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import { Input } from "@mcpjam/design-system/input";
import { MAX_REPLAY_LIMIT } from "@mcpjam/sdk/browser";
import { Combobox } from "@/components/ui/combobox";
import type { EventDescriptorView } from "@/shared/events-api";
import type { DeliveryModeKey, ModeDraft } from "./events-conformance-draft";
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
  /** The check needs the server's replay limit, which only the user knows. */
  showReplayLimit?: boolean;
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
  showReplayLimit = false,
  catalogStatus,
  catalogEvents,
  serverTools,
  onChange,
}: EventsModeCheckCardProps) {
  const modeEvents = useMemo(
    () =>
      catalogEvents.filter(
        (event) =>
          Array.isArray(event.delivery) &&
          modes.some((mode) => event.delivery.includes(mode)),
      ),
    [catalogEvents, modes],
  );
  const selectedDescriptor = modeEvents.find(
    (event) => event.name === draft.eventName,
  );
  const required = selectedDescriptor?.inputSchema?.required;
  const unset = namesOffLimits ? NO_EVENT : AUTOMATIC_EVENT;
  const eventLabel = namesOffLimits ? "Off-limits event" : "Event";

  return (
    <div
      className="space-y-2.5 rounded-md border border-border bg-card p-3 text-xs"
      data-testid={`conformance-events-mode-card-${modes.join("-")}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="font-medium text-card-foreground"
          data-testid="conformance-events-auto-mode"
        >
          {modeLabels(modes)}
        </span>
      </div>

      <div className="space-y-3">
        <div className="space-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {eventLabel}
          </span>
          <Combobox
            aria-label={eventLabel}
            className="h-8 w-full text-xs"
            items={[
              { value: "", label: unset },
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
          {namesOffLimits && (
            <p className="text-xs text-muted-foreground">
              Choose an event and arguments this connection has no permission
              to subscribe to. The check is skipped until you do.
            </p>
          )}
        </div>

        {Array.isArray(required) && required.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Required arguments include {required.join(", ")}.
          </p>
        )}
        {draft.eventName.trim() && (
          <SchemaOrJsonArgsField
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

        {showReplayLimit && (
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Replay limit
            </span>
            <Input
              type="number"
              min={1}
              max={MAX_REPLAY_LIMIT}
              placeholder="Empty = check is skipped"
              aria-label="Replay limit"
              value={draft.replayLimit}
              onChange={(e) => onChange({ replayLimit: e.target.value })}
              className="h-8 text-xs"
            />
          </div>
        )}

        {showTrigger && draft.eventName.trim() && (
          <EventsModeTriggerFields
            label={modeLabels(modes)}
            post={post}
            draft={draft}
            serverTools={serverTools}
            onChange={onChange}
          />
        )}
      </div>
    </div>
  );
}
