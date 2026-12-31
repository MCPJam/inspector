import { useId, useMemo, useState } from "react";
import type { Tool } from "@modelcontextprotocol/client";
import { Button } from "@mcpjam/design-system/button";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { type ModeDraft, type TriggerKind } from "./events-conformance-draft";
import { SchemaOrJsonArgsField } from "./SchemaOrJsonArgsField";

const CUSTOM_TOOL_VALUE = "__custom_tool__";

export type PostControls = {
  saved?: { version: string; hasBody: boolean };
  loading: boolean;
  remove: (version: string) => Promise<void>;
};

export function EventsModeTriggerFields({
  post,
  label,
  draft,
  serverTools,
  onChange,
  canWait = true,
  need,
}: {
  post?: PostControls;
  /** The delivery modes, for the field names a screen reader says. */
  label: string;
  draft: ModeDraft;
  serverTools: readonly Tool[];
  onChange: (patch: Partial<ModeDraft>) => void;
  /** False for a check that must make the events itself, many in a row. */
  canWait?: boolean;
  /** The missing tool or URL, shown in red. */
  need?: string;
}) {
  const needId = useId();
  const invalid = {
    "aria-invalid": Boolean(need),
    "aria-describedby": need && needId,
  };
  const selectedTool = useMemo(
    () =>
      serverTools.find((tool) => tool.name === draft.triggerToolName.trim()),
    [serverTools, draft.triggerToolName],
  );
  const [customToolMode, setCustomToolMode] = useState(() =>
    Boolean(
      draft.triggerToolName.trim() &&
      !serverTools.some((t) => t.name === draft.triggerToolName.trim()),
    ),
  );
  const toolSelectValue = customToolMode
    ? CUSTOM_TOOL_VALUE
    : selectedTool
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
    <div className="space-y-4 border-t border-border pt-4">
      <div className="space-y-1">
        <span className="text-xs font-medium text-card-foreground">
          Trigger
        </span>
        <Select
          value={draft.triggerKind}
          onValueChange={(v) => handleTriggerKindChange(v as TriggerKind)}
        >
          <SelectTrigger
            className="h-8 w-full text-xs"
            aria-label={`${label} trigger`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {canWait && (
              <SelectItem value="wait">Wait for real event</SelectItem>
            )}
            <SelectItem value="tool">Call MCP tool</SelectItem>
            <SelectItem value="url">POST URL</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {draft.triggerKind === "tool" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <span className="text-xs font-medium text-card-foreground">
              MCP tool
            </span>
            {serverTools.length > 0 ? (
              <div className="space-y-1.5">
                <Select
                  value={toolSelectValue}
                  onValueChange={(value) => {
                    if (value === CUSTOM_TOOL_VALUE) {
                      setCustomToolMode(true);
                      onChange({
                        triggerToolName: "",
                        triggerToolArgsJson: "",
                      });
                    } else {
                      setCustomToolMode(false);
                      onChange(
                        value !== draft.triggerToolName
                          ? { triggerToolName: value, triggerToolArgsJson: "" }
                          : { triggerToolName: value },
                      );
                    }
                  }}
                >
                  <SelectTrigger
                    className="h-8 w-full text-xs"
                    aria-label={`${label} MCP tool`}
                    {...(toolSelectValue ? {} : invalid)}
                  >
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
                    {...invalid}
                    value={draft.triggerToolName}
                    onChange={(e) =>
                      onChange({ triggerToolName: e.target.value })
                    }
                    className="h-8 w-full text-xs"
                  />
                )}
              </div>
            ) : (
              <Input
                placeholder="Tool name (e.g. publish_event)"
                {...invalid}
                value={draft.triggerToolName}
                onChange={(e) => onChange({ triggerToolName: e.target.value })}
                className="h-8 w-full text-xs"
              />
            )}
            <FieldError id={needId} className="text-xs">
              {need}
            </FieldError>
          </div>

          {draft.triggerToolName.trim() && (
            <SchemaOrJsonArgsField
              key={selectedTool?.name}
              label="Tool arguments"
              schema={
                selectedTool?.inputSchema as Record<string, unknown> | undefined
              }
              valueJson={draft.triggerToolArgsJson}
              onChangeJson={(triggerToolArgsJson) =>
                onChange({ triggerToolArgsJson })
              }
            />
          )}
        </div>
      )}

      {draft.triggerKind === "url" && (
        <div className="space-y-3">
          {post?.loading ? (
            <p className="text-xs">Loading saved trigger…</p>
          ) : post?.saved && !draft.replacingPost ? (
            <div className="space-y-1 text-xs">
              <div>
                POST URL <span aria-label="Saved URL">••••••••</span>
              </div>
              {post.saved.hasBody && (
                <div>
                  JSON body <span aria-label="Saved body">••••••••</span>
                </div>
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onChange({
                      replacingPost: post.saved?.version,
                      triggerUrl: "",
                      triggerUrlBodyJson: "",
                    })
                  }
                >
                  Replace
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (post.saved) void post.remove(post.saved.version);
                  }}
                >
                  Delete
                </Button>
              </div>
              <p className="text-muted-foreground">
                Only you can use this saved trigger. Headers apply to this run
                only.
              </p>
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {post
                  ? "The URL and body are saved encrypted when you run this check. Headers apply to this run only."
                  : "The URL, body and headers apply to this run only."}
              </p>
              {draft.replacingPost && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    onChange({
                      replacingPost: undefined,
                      triggerUrl: "",
                      triggerUrlBodyJson: "",
                    })
                  }
                >
                  Cancel replacement
                </Button>
              )}
              <Input
                placeholder="https://api.example.com/trigger-event"
                {...invalid}
                value={draft.triggerUrl}
                onChange={(e) => onChange({ triggerUrl: e.target.value })}
                className="h-8 w-full text-xs"
              />
              <FieldError id={needId} className="text-xs">
                {need}
              </FieldError>
              <SchemaOrJsonArgsField
                label="POST JSON body"
                valueJson={draft.triggerUrlBodyJson}
                onChangeJson={(triggerUrlBodyJson) =>
                  onChange({ triggerUrlBodyJson })
                }
              />
            </>
          )}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">
                Custom headers (masked)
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
      <TriggerTiming
        label={label}
        draft={draft}
        showDelay={canWait && draft.triggerKind !== "wait"}
        onChange={onChange}
      />
    </div>
  );
}

function TriggerTiming({
  label,
  draft,
  showDelay,
  onChange,
}: {
  label: string;
  draft: ModeDraft;
  showDelay: boolean;
  onChange: (patch: Partial<ModeDraft>) => void;
}) {
  const wait = draft.waitForEventMs;
  const delay = draft.triggerDelayMs || "0";
  const timeout = !wait
    ? "Default"
    : Number(wait) >= 1000
      ? `${Number(wait) / 1000} s`
      : `${wait} ms`;

  return (
    <details className="group/timing @container border-t border-border pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
        <ChevronRight className="size-3.5 group-open/timing:rotate-90" />
        Timing
        <span className="ml-auto text-muted-foreground group-open/timing:hidden">
          {showDelay && `${delay} ms delay · `}
          {timeout} timeout
        </span>
      </summary>
      <div className={showDelay ? "mt-3 grid gap-3 @sm:grid-cols-2" : "mt-3"}>
        {showDelay && (
          <TimingField
            title="Trigger delay"
            label={`${label} trigger delay (ms)`}
            hint={
              draft.triggerKind === "tool"
                ? "Wait before calling the tool."
                : "Wait before sending the request."
            }
            min={0}
            value={draft.triggerDelayMs}
            onChange={(triggerDelayMs) => onChange({ triggerDelayMs })}
          />
        )}
        <TimingField
          title="Event timeout"
          label={`${label} wait for event (ms)`}
          hint="How long to wait for the event."
          min={100}
          value={wait}
          onChange={(waitForEventMs) => onChange({ waitForEventMs })}
        />
      </div>
    </details>
  );
}

function TimingField({
  title,
  label,
  hint,
  min,
  value,
  onChange,
}: {
  title: string;
  label: string;
  hint: string;
  min: number;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block space-y-1 font-medium">
      {title}
      <span className="relative block">
        <Input
          type="number"
          min={min}
          max={300000}
          placeholder={min === 0 ? "0" : "Default"}
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 pr-9 text-xs"
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground">
          ms
        </span>
      </span>
      <span className="block text-[11px] font-normal text-muted-foreground">
        {hint}
      </span>
    </label>
  );
}
