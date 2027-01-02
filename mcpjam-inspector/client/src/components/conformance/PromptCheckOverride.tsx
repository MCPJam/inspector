import { useEffect, useEffectEvent, useId, useState } from "react";
import type { MCPPrompt } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type { ServerWithName } from "@/hooks/use-app-state";
import { listPrompts } from "@/lib/apis/mcp-prompts-api";
import type { ConformancePromptOverride } from "@/shared/conformance-settings";
import { FIELD_BOX } from "./ArgumentFields";
import { ConformanceToolArgs } from "./ConformanceToolArgs";

// Prompt values carry a prefix, so no prompt name can equal the "none" value.
const NONE = "none";
const PROMPT_VALUE_PREFIX = "prompt:";
const promptValue = (name: string) => `${PROMPT_VALUE_PREFIX}${name}`;

/**
 * A prompt's arguments as the schema the shared form reads: all strings. A
 * saved argument the server does not list is still sent, so it gets a field.
 */
function argumentsSchema(
  prompt: MCPPrompt | undefined,
  saved: Record<string, string>,
): Record<string, unknown> {
  const listed = prompt?.arguments ?? [];
  const names = new Set(listed.map((arg) => arg.name));
  const unlisted = Object.keys(saved).filter((name) => !names.has(name));
  return {
    type: "object",
    properties: Object.fromEntries([
      ...listed.map(({ name, description }) => [
        name,
        { type: "string", description },
      ]),
      ...unlisted.map((name) => [name, { type: "string" }]),
    ]),
    required: listed.filter((arg) => arg.required).map((arg) => arg.name),
  };
}

/** Prompts a run can use: a blank name is refused by the run route. */
function pickablePrompts(listed: MCPPrompt[]): MCPPrompt[] {
  const seen = new Set<string>();
  return listed.filter((prompt) => {
    if (!prompt.name.trim() || seen.has(prompt.name)) return false;
    seen.add(prompt.name);
    return true;
  });
}

export function PromptCheckOverride({
  server,
  picked,
  opened,
  override,
  onChange,
  onInvalidChange,
}: {
  server: ServerWithName;
  picked: boolean;
  /** The row is open: only then is the pick's argument list needed. */
  opened: boolean;
  override?: ConformancePromptOverride;
  onChange: (override?: ConformancePromptOverride) => void;
  onInvalidChange: (valid: boolean) => void;
}) {
  const promptId = useId();
  const connected = server.connectionStatus === "connected";
  const [prompts, setPrompts] = useState<MCPPrompt[]>([]);
  const [open, setOpen] = useState(false);
  const [listStatus, setListStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const loadPrompts = () => {
    if (!connected || listStatus === "loading" || listStatus === "ready")
      return;
    setListStatus("loading");
    // Without a cursor the list holds every page.
    void listPrompts(server.name, { refresh: true })
      .then((listed) => {
        setPrompts(pickablePrompts(listed));
        setListStatus("ready");
      })
      .catch(() => {
        setListStatus("error");
        setOpen(false);
      });
  };

  // A prompt picked earlier needs the list to know its arguments.
  const needsList =
    picked && opened && connected && Boolean(override) && listStatus === "idle";
  const loadForPick = useEffectEvent(loadPrompts);
  useEffect(() => {
    if (needsList) loadForPick();
  }, [needsList]);

  if (!picked) return null;

  const handlePromptChange = (value: string) =>
    onChange(
      value.startsWith(PROMPT_VALUE_PREFIX)
        ? { promptName: value.slice(PROMPT_VALUE_PREFIX.length) }
        : undefined,
    );

  const current = override?.promptName;
  const currentPrompt = prompts.find((prompt) => prompt.name === current);
  const savedArguments = override?.arguments ?? {};
  // Until the list lands, the form would miss the prompt's own arguments.
  const listPending =
    connected && (listStatus === "idle" || listStatus === "loading");

  return (
    <div className={`${FIELD_BOX} space-y-2`}>
      <div className="space-y-1">
        <Label htmlFor={promptId} className="text-xs">
          Prompt
        </Label>
        <Select
          open={open}
          value={current === undefined ? NONE : promptValue(current)}
          onValueChange={handlePromptChange}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (nextOpen) loadPrompts();
          }}
          disabled={!connected}
        >
          <SelectTrigger id={promptId} className="h-8 w-full text-xs">
            <SelectValue placeholder="Select a prompt" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No prompt selected</SelectItem>
            {current !== undefined && !currentPrompt ? (
              // The current pick before the list loads, or one the server no
              // longer lists. It says nothing about whether it is saved.
              <SelectItem value={promptValue(current)}>
                {listStatus === "ready" ? `${current} (not listed)` : current}
              </SelectItem>
            ) : null}
            {prompts.map((prompt) => (
              <SelectItem key={prompt.name} value={promptValue(prompt.name)}>
                {prompt.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">Used only by this check.</p>
      </div>
      {override && !listPending ? (
        // Keyed by prompt: its form, or the Raw JSON switch, starts over.
        <ConformanceToolArgs
          key={`${listStatus}:${override.promptName}`}
          label="Prompt arguments"
          stringsOnly
          inputSchema={argumentsSchema(currentPrompt, savedArguments)}
          value={savedArguments}
          onChange={(next) =>
            onChange({
              promptName: override.promptName,
              ...(Object.keys(next).length > 0
                ? { arguments: next as Record<string, string> }
                : {}),
            })
          }
          onInvalidChange={(invalid) => onInvalidChange(!invalid)}
        />
      ) : null}
      {listStatus === "loading" ? (
        <p className="text-xs text-muted-foreground">Loading prompts…</p>
      ) : null}
      {listStatus === "error" ? (
        <div className="flex items-center gap-2">
          <p className="text-xs text-destructive">
            Could not load prompts. Reconnect the server and try again.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={loadPrompts}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {listStatus === "ready" && prompts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No prompts are available on this server.
        </p>
      ) : null}
    </div>
  );
}
