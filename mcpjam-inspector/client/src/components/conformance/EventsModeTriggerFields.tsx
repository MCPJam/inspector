import { useMemo, useState } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { Code2, Plus, Trash2 } from "lucide-react";
import { EventJsonEditor } from "@/components/events/SubscribeForm";
import { ParametersForm } from "@/components/ui-playground/ParametersForm";
import {
  buildParametersFromFields,
  generateFormFieldsFromSchema,
  type FormField,
} from "@/lib/tool-form";
import {
  MODE_LABELS,
  parseJsonObject,
  type DeliveryModeKey,
  type ModeDraft,
  type TriggerKind,
} from "./events-conformance-draft";

const CUSTOM_TOOL_VALUE = "__custom_tool__";

function fieldsFromSchemaAndJson(
  schema: Record<string, unknown> | undefined,
  jsonText: string,
): FormField[] {
  const base = generateFormFieldsFromSchema(schema);
  if (base.length === 0) return [];
  const parsed = parseJsonObject(jsonText, "arguments");
  if (!parsed.ok || !parsed.value) return base;
  return base.map((field) => {
    if (!(field.name in parsed.value!)) return field;
    const raw = parsed.value![field.name];
    return {
      ...field,
      value:
        field.type === "array" || field.type === "object"
          ? JSON.stringify(raw, null, 2)
          : raw,
      isSet: true,
    };
  });
}

export function SchemaOrJsonArgsField({
  label,
  schema,
  valueJson,
  onChangeJson,
}: {
  label: string;
  schema?: Record<string, unknown>;
  valueJson: string;
  onChangeJson: (nextJson: string) => void;
}) {
  const fields = useMemo(
    () => fieldsFromSchemaAndJson(schema, valueJson),
    [schema, valueJson],
  );
  const hasSchemaForm = fields.length > 0;
  const [rawMode, setRawMode] = useState(false);
  const showRaw = !hasSchemaForm || rawMode;

  const updateFields = (nextFields: FormField[]) => {
    const built = buildParametersFromFields(nextFields);
    onChangeJson(
      Object.keys(built).length > 0 ? JSON.stringify(built, null, 2) : "",
    );
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          {label}
        </span>
        {hasSchemaForm && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 gap-1 px-1.5 text-[11px] text-muted-foreground"
            onClick={() => setRawMode((prev) => !prev)}
          >
            <Code2 className="size-3" />
            {showRaw ? "Form" : "Raw JSON"}
          </Button>
        )}
      </div>
      {showRaw ? (
        <EventJsonEditor
          label={label}
          value={valueJson}
          onChange={onChangeJson}
        />
      ) : (
        <div className="rounded-md border border-border bg-background/60">
          <ParametersForm
            fields={fields}
            onFieldChange={(name, value) =>
              updateFields(
                fields.map((f) =>
                  f.name === name ? { ...f, value, isSet: true } : f,
                ),
              )
            }
            onToggleField={(name, isSet) =>
              updateFields(
                fields.map((f) => (f.name === name ? { ...f, isSet } : f)),
              )
            }
          />
        </div>
      )}
    </div>
  );
}

export function EventsModeTriggerFields({
  mode,
  draft,
  serverTools,
  onChange,
}: {
  mode: DeliveryModeKey;
  draft: ModeDraft;
  serverTools: readonly Tool[];
  onChange: (patch: Partial<ModeDraft>) => void;
}) {
  const selectedTool = useMemo(
    () => serverTools.find((tool) => tool.name === draft.triggerToolName.trim()),
    [serverTools, draft.triggerToolName],
  );
  const toolSelectValue = selectedTool
    ? selectedTool.name
    : draft.triggerToolName.trim()
      ? CUSTOM_TOOL_VALUE
      : "";

  const handleTriggerKindChange = (kind: TriggerKind) => {
    const nextWait =
      kind === "wait" && draft.waitForEventMs === "5000"
        ? "60000"
        : kind !== "wait" && draft.waitForEventMs === "60000"
          ? "5000"
          : draft.waitForEventMs;
    onChange({ triggerKind: kind, waitForEventMs: nextWait });
  };

  return (
    <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="space-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            Trigger
          </span>
          <Select
            value={draft.triggerKind}
            onValueChange={(v) => handleTriggerKindChange(v as TriggerKind)}
          >
            <SelectTrigger
              className="h-7 text-xs"
              aria-label={`${MODE_LABELS[mode]} trigger`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="wait">Wait for real event</SelectItem>
              <SelectItem value="tool">Call MCP tool</SelectItem>
              <SelectItem value="url">HTTP POST URL</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {draft.triggerKind !== "wait" && (
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Delay before trigger (ms)
            </span>
            <Input
              type="number"
              min={0}
              max={300000}
              placeholder="0"
              aria-label={`${MODE_LABELS[mode]} trigger delay (ms)`}
              value={draft.triggerDelayMs}
              onChange={(e) => onChange({ triggerDelayMs: e.target.value })}
              className="h-7 text-xs"
            />
          </div>
        )}

        <div className="space-y-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            Wait for event (ms)
          </span>
          <Input
            type="number"
            min={100}
            max={300000}
            aria-label={`${MODE_LABELS[mode]} wait for event (ms)`}
            value={draft.waitForEventMs}
            onChange={(e) => onChange({ waitForEventMs: e.target.value })}
            className="h-7 text-xs"
          />
        </div>
      </div>

      {draft.triggerKind === "tool" && (
        <div className="space-y-2 pt-1">
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              MCP tool
            </span>
            {serverTools.length > 0 ? (
              <div className="space-y-1.5">
                <Select
                  value={toolSelectValue}
                  onValueChange={(value) =>
                    onChange({
                      triggerToolName:
                        value === CUSTOM_TOOL_VALUE ? "" : value,
                    })
                  }
                >
                  <SelectTrigger className="h-7 text-xs">
                    <SelectValue placeholder="Choose a tool" />
                  </SelectTrigger>
                  <SelectContent>
                    {serverTools.map((tool) => (
                      <SelectItem key={tool.name} value={tool.name}>
                        {tool.name}
                      </SelectItem>
                    ))}
                    <SelectItem value={CUSTOM_TOOL_VALUE}>
                      Custom tool name…
                    </SelectItem>
                  </SelectContent>
                </Select>
                {toolSelectValue === CUSTOM_TOOL_VALUE && (
                  <Input
                    placeholder="Tool name (e.g. publish_event)"
                    value={draft.triggerToolName}
                    onChange={(e) =>
                      onChange({ triggerToolName: e.target.value })
                    }
                    className="h-7 text-xs"
                  />
                )}
              </div>
            ) : (
              <Input
                placeholder="Tool name (e.g. publish_event)"
                value={draft.triggerToolName}
                onChange={(e) => onChange({ triggerToolName: e.target.value })}
                className="h-7 text-xs"
              />
            )}
          </div>

          <SchemaOrJsonArgsField
            label="Tool arguments"
            schema={
              selectedTool?.inputSchema as Record<string, unknown> | undefined
            }
            valueJson={draft.triggerToolArgsJson}
            onChangeJson={(triggerToolArgsJson) =>
              onChange({ triggerToolArgsJson })
            }
          />
        </div>
      )}

      {draft.triggerKind === "url" && (
        <div className="space-y-2 pt-1">
          <Input
            placeholder="https://api.example.com/trigger-event"
            value={draft.triggerUrl}
            onChange={(e) => onChange({ triggerUrl: e.target.value })}
            className="h-7 text-xs"
          />
          <SchemaOrJsonArgsField
            label="POST JSON body"
            valueJson={draft.triggerUrlBodyJson}
            onChangeJson={(triggerUrlBodyJson) =>
              onChange({ triggerUrlBodyJson })
            }
          />
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">
                Custom headers (masked, never saved)
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() =>
                  onChange({
                    triggerHeaders: [
                      ...draft.triggerHeaders,
                      {
                        id: `${Date.now()}-${Math.random()}`,
                        key: "",
                        value: "",
                      },
                    ],
                  })
                }
              >
                <Plus className="mr-1 size-3" /> Add header
              </Button>
            </div>
            {draft.triggerHeaders.map((h) => (
              <div key={h.id} className="flex items-center gap-1.5">
                <Input
                  placeholder="Header name"
                  value={h.key}
                  onChange={(e) =>
                    onChange({
                      triggerHeaders: draft.triggerHeaders.map((item) =>
                        item.id === h.id
                          ? { ...item, key: e.target.value }
                          : item,
                      ),
                    })
                  }
                  className="h-7 flex-1 text-xs"
                />
                <Input
                  type="password"
                  placeholder="Header value"
                  value={h.value}
                  onChange={(e) =>
                    onChange({
                      triggerHeaders: draft.triggerHeaders.map((item) =>
                        item.id === h.id
                          ? { ...item, value: e.target.value }
                          : item,
                      ),
                    })
                  }
                  className="h-7 flex-1 text-xs"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label="Remove header"
                  onClick={() =>
                    onChange({
                      triggerHeaders: draft.triggerHeaders.filter(
                        (item) => item.id !== h.id,
                      ),
                    })
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
