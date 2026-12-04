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
import { listPromptsForConformancePicker } from "@/lib/apis/mcp-prompts-api";
import type { ConformancePromptOverride } from "@/shared/conformance-settings";

const NONE = "__none__";

function argumentsText(override?: ConformancePromptOverride) {
  return override?.arguments
    ? JSON.stringify(override.arguments, null, 2)
    : "";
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
  const [listStatus, setListStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [argumentsDraft, setArgumentsDraft] = useState(() => argumentsText(override));
  const [argumentsError, setArgumentsError] = useState<string | null>(null);
  const loadPrompts = () => {
    if (!connected || listStatus === "loading" || listStatus === "ready") return;
    setListStatus("loading");
    void listPromptsForConformancePicker(server.name, { refresh: true })
      .then((listed) => {
        setPrompts(listed);
        setListStatus("ready");
      })
      .catch(() => {
        setListStatus("error");
        setOpen(false);
      });
  };

  if (!picked) return null;

  const handlePromptChange = (promptName: string) => {
    if (promptName === NONE) {
      onChange(undefined);
      setArgumentsDraft("");
      setArgumentsError(null);
      onInvalidChange(true);
      return;
    }
    onChange({ promptName });
    setArgumentsDraft("");
    setArgumentsError(null);
    onInvalidChange(true);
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

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-3">
      <div className="space-y-1">
        <Label htmlFor={promptId} className="text-xs">
          Prompt
        </Label>
        <Select
          open={open}
          value={override?.promptName ?? NONE}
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
            {override?.promptName &&
            !prompts.some((prompt) => prompt.name === override.promptName) ? (
              <SelectItem value={override.promptName}>
                {override.promptName} (saved)
              </SelectItem>
            ) : null}
            {prompts.map((prompt) => (
              <SelectItem key={prompt.name} value={prompt.name}>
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
