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
import { Plus, Trash2 } from "lucide-react";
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
    <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
      <div
        className={`grid grid-cols-1 gap-2 ${canWait ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}
      >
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
              aria-label={`${label} trigger`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {canWait && (
                <SelectItem value="wait">Wait for real event</SelectItem>
              )}
              <SelectItem value="tool">Call MCP tool</SelectItem>
              <SelectItem value="url">HTTP POST URL</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {canWait && draft.triggerKind !== "wait" && (
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Delay before trigger (ms)
            </span>
            <Input
              type="number"
              min={0}
              max={300000}
              placeholder="0"
              aria-label={`${label} trigger delay (ms)`}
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
            aria-label={`${label} wait for event (ms)`}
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
                    className="h-7 text-xs"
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
                    className="h-7 text-xs"
                  />
                )}
              </div>
            ) : (
              <Input
                placeholder="Tool name (e.g. publish_event)"
                {...invalid}
                value={draft.triggerToolName}
                onChange={(e) => onChange({ triggerToolName: e.target.value })}
                className="h-7 text-xs"
              />
            )}
            <FieldError id={needId} className="text-xs">
              {need}
            </FieldError>
          </div>

          {draft.triggerToolName.trim() && (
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
          )}
        </div>
      )}

      {draft.triggerKind === "url" && (
        <div className="space-y-2 pt-1">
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
                className="h-7 text-xs"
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
    </div>
  );
}
