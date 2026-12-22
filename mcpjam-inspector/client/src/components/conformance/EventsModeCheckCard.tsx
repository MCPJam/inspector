import { useMemo } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import { resolveAutoEventForMode } from "@mcpjam/sdk/browser";
import { Input } from "@mcpjam/design-system/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type { EventDescriptorView } from "@/shared/events-api";
import {
  MODE_LABELS,
  parseJsonObject,
  type DeliveryModeKey,
  type ModeDraft,
} from "./events-conformance-draft";
import { EventsModeTriggerFields } from "./EventsModeTriggerFields";
import { SchemaOrJsonArgsField } from "./SchemaOrJsonArgsField";

const AUTO_EVENT_VALUE = "__auto__";

export interface EventsModeCheckCardProps {
  mode: DeliveryModeKey;
  draft: ModeDraft;
  showModePicker: boolean;
  catalogEvents: readonly EventDescriptorView[];
  serverTools: readonly Tool[];
  onChange: (patch: Partial<ModeDraft>) => void;
}

export function EventsModeCheckCard({
  mode,
  draft,
  showModePicker,
  catalogEvents,
  serverTools,
  onChange,
}: EventsModeCheckCardProps) {
  const active = !showModePicker || draft.enabled;
  const modeEvents = useMemo(
    () =>
      catalogEvents.filter(
        (event) => Array.isArray(event.delivery) && event.delivery.includes(mode),
      ),
    [catalogEvents, mode],
  );
  const parsedArgs = useMemo(
    () => parseJsonObject(draft.argumentsJson, "args"),
    [draft.argumentsJson],
  );
  const autoEvent = useMemo(
    () =>
      resolveAutoEventForMode(
        catalogEvents,
        mode,
        parsedArgs.ok ? parsedArgs.value : undefined,
      ),
    [catalogEvents, mode, parsedArgs],
  );
  const selectedDescriptor = useMemo(() => {
    const trimmed = draft.eventName.trim();
    if (!trimmed) return autoEvent;
    return catalogEvents.find((event) => event.name === trimmed);
  }, [catalogEvents, draft.eventName, autoEvent]);

  return (
    <div
      className="space-y-2.5 rounded-md border border-border bg-card p-3 text-xs"
      data-testid={`conformance-events-mode-card-${mode}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showModePicker ? (
          <label className="flex items-center gap-1.5 font-medium text-card-foreground">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => onChange({ enabled: e.target.checked })}
            />
            {MODE_LABELS[mode]}
          </label>
        ) : (
          <span
            className="font-medium text-card-foreground"
            data-testid="conformance-events-auto-mode"
          >
            {MODE_LABELS[mode]}
          </span>
        )}
      </div>

      {active && (
        <div className="space-y-3">
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Event
            </span>
            {modeEvents.length > 0 ? (
              <Select
                value={draft.eventName.trim() || AUTO_EVENT_VALUE}
                onValueChange={(value) => {
                  const nextEventName =
                    value === AUTO_EVENT_VALUE ? "" : value;
                  const currentResolved =
                    draft.eventName.trim() || autoEvent?.name || "";
                  const nextResolved = nextEventName || autoEvent?.name || "";
                  onChange(
                    nextResolved !== currentResolved
                      ? { eventName: nextEventName, argumentsJson: "" }
                      : { eventName: nextEventName },
                  );
                }}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO_EVENT_VALUE}>
                    {autoEvent
                      ? `Auto-select (${autoEvent.name})`
                      : "Auto-select from catalog"}
                  </SelectItem>
                  {modeEvents.map((event) => (
                    <SelectItem key={event.name} value={event.name}>
                      {event.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                placeholder="Event name (optional; auto-selects from catalog)"
                value={draft.eventName}
                onChange={(e) => onChange({ eventName: e.target.value })}
                className="h-8 text-xs"
              />
            )}
          </div>

          <SchemaOrJsonArgsField
            label="Subscription arguments"
            schema={
              selectedDescriptor?.inputSchema as
                | Record<string, unknown>
                | undefined
            }
            valueJson={draft.argumentsJson}
            onChangeJson={(argumentsJson) => onChange({ argumentsJson })}
          />

          <EventsModeTriggerFields
            mode={mode}
            draft={draft}
            serverTools={serverTools}
            onChange={onChange}
          />
        </div>
      )}
    </div>
  );
}
