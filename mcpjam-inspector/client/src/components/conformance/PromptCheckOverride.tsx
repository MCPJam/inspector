import { useId, useState } from "react";
import type { MCPPrompt } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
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

// Prompt values carry a prefix, so no prompt name can equal the "none" value.
const NONE = "none";
const PROMPT_VALUE_PREFIX = "prompt:";
const promptValue = (name: string) => `${PROMPT_VALUE_PREFIX}${name}`;

function argumentsText(override?: ConformancePromptOverride) {
  return override?.arguments
    ? JSON.stringify(override.arguments, null, 2)
    : "";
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
  override,
  onChange,
  onInvalidChange,
}: {
  server: ServerWithName;
  picked: boolean;
  override?: ConformancePromptOverride;
  onChange: (override?: ConformancePromptOverride) => void;
  onInvalidChange: (valid: boolean) => void;
}) {
  const promptId = useId();
  const argumentsId = useId();
  const connected = server.connectionStatus === "connected";
  const [prompts, setPrompts] = useState<MCPPrompt[]>([]);
  const [open, setOpen] = useState(false);
  const [listStatus, setListStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [argumentsDraft, setArgumentsDraft] = useState(() =>
    argumentsText(override),
  );
  const [argumentsError, setArgumentsError] = useState<string | null>(null);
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

  if (!picked) return null;

  const handlePromptChange = (value: string) => {
    setArgumentsDraft("");
    setArgumentsError(null);
    onInvalidChange(true);
    onChange(
      value.startsWith(PROMPT_VALUE_PREFIX)
        ? { promptName: value.slice(PROMPT_VALUE_PREFIX.length) }
        : undefined,
    );
  };

  const handleArgumentsChange = (value: string) => {
    setArgumentsDraft(value);
    const promptName = override?.promptName;
    if (!promptName || !value.trim()) {
      if (promptName) onChange({ promptName });
      setArgumentsError(null);
      onInvalidChange(true);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Arguments must be a JSON object.");
      }
      if (Object.values(parsed).some((entry) => typeof entry !== "string")) {
        throw new Error("Prompt argument values must be strings.");
      }
      onChange({ promptName, arguments: parsed as Record<string, string> });
      setArgumentsError(null);
      onInvalidChange(true);
    } catch (error) {
      setArgumentsError(
        error instanceof Error && error.message.startsWith("Prompt argument")
          ? error.message
          : "Enter a JSON object with string values.",
      );
      onInvalidChange(false);
    }
  };

  const current = override?.promptName;
  const currentListed = prompts.some((prompt) => prompt.name === current);

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-3">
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
            if (nextOpen) {
              if (!argumentsError) onInvalidChange(true);
              loadPrompts();
            }
          }}
          disabled={!connected}
        >
          <SelectTrigger id={promptId} className="h-8 w-full text-xs">
            <SelectValue placeholder="Select a prompt" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No prompt selected</SelectItem>
            {current !== undefined && !currentListed ? (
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
      {override ? (
        <div className="space-y-1">
          <Label htmlFor={argumentsId} className="text-xs">
            Arguments (JSON)
          </Label>
          <Textarea
            id={argumentsId}
            value={argumentsDraft}
            onChange={(event) => handleArgumentsChange(event.target.value)}
            rows={3}
            className="font-mono text-xs"
            aria-invalid={argumentsError !== null}
          />
          {argumentsError ? (
            <p className="text-xs text-destructive">{argumentsError}</p>
          ) : null}
        </div>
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
