import { useRef, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Textarea } from "@mcpjam/design-system/textarea";
import { cn } from "@mcpjam/design-system/cn";
import { Paperclip, Pencil, Users, X } from "lucide-react";
import { RequiredMark } from "@/components/shared/required-mark";
import { SWARM_DESCRIPTION_MAX_CHARS } from "@/shared/swarm-description";
import { DESCRIBE_ATTACHMENT_ACCEPT } from "./describe-attachment";
import {
  PersonaPickerPopover,
  type PersonaPickerOption,
} from "./persona-picker-popover";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";

export function NewSwarmDescribeStep({
  header,
  targets,
  children,
  description,
  onDescriptionChange,
  descriptionTooLong,
  personas,
  selectedPersonas,
  onTogglePersona,
  attachDisabled,
  attachError,
  onAttach,
}: {
  header: ReactNode;
  targets: ReactNode;
  children: ReactNode;
  description: string;
  onDescriptionChange: (description: string) => void;
  descriptionTooLong: boolean;
  personas: readonly PersonaPickerOption[];
  selectedPersonas: readonly PersonaPickerOption[];
  onTogglePersona: (personaId: string) => void;
  attachDisabled: boolean;
  attachError: string | null;
  onAttach: (files: FileList | null) => Promise<void>;
}) {
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const attachInput = useRef<HTMLInputElement>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [personaPickerOpen, setPersonaPickerOpen] = useState(false);

  return (
    <div
      className="@container mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8"
      data-testid="new-swarm-describe-step"
    >
      {header}
      <div className="space-y-1.5">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">
          Create a swarm
        </h2>
        <p className="text-sm leading-relaxed text-foreground">
          See how simulated users interact with your server.
        </p>
      </div>

      <div className="grid items-start gap-6 @min-[44rem]:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <section
          aria-labelledby="new-swarm-users-heading"
          className="min-w-0 space-y-3"
        >
          <h3
            id="new-swarm-users-heading"
            className="text-sm font-semibold text-foreground"
          >
            How do you want to add users?
            <RequiredMark />
          </h3>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-2">
            <Button
              type="button"
              variant="outline"
              className="justify-start"
              onClick={() => descriptionInput.current?.focus()}
            >
              <Pencil aria-hidden />
              Write a description
            </Button>
            {personas.length > 0 ? (
              <PersonaPickerPopover
                personas={personas}
                open={personaPickerOpen}
                onOpenChange={setPersonaPickerOpen}
                groupLabel="Choose personas"
                triggerLabel="Use saved personas"
                triggerVariant="outline"
                triggerIcon={<Users aria-hidden />}
                triggerClassName="justify-start"
                triggerTestId="new-swarm-add-existing-personas"
                listTestId="new-swarm-existing-personas"
                mode={{
                  kind: "toggle",
                  selectedIds: selectedPersonas.map((persona) => persona._id),
                  onToggle: onTogglePersona,
                }}
              />
            ) : null}
          </div>
          <Textarea
            ref={descriptionInput}
            id="new-swarm-describe"
            aria-label="User description"
            aria-describedby="new-swarm-describe-count"
            aria-invalid={descriptionTooLong || undefined}
            data-testid="new-swarm-describe-input"
            value={description}
            rows={5}
            placeholder="e.g. Finance ops reconciling payouts, and devs wiring up subscription billing."
            onChange={(event) => onDescriptionChange(event.target.value)}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              // An unclaimed file drop opens the file in place of the app.
              event.preventDefault();
              if (!attachDisabled) setDraggingFile(true);
            }}
            onDragLeave={() => setDraggingFile(false)}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setDraggingFile(false);
              if (!attachDisabled) void onAttach(event.dataTransfer.files);
            }}
            className={cn(
              draggingFile && "border-dashed border-primary bg-primary/5",
            )}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              ref={attachInput}
              type="file"
              accept={DESCRIBE_ATTACHMENT_ACCEPT}
              tabIndex={-1}
              aria-hidden
              className="sr-only"
              data-testid="new-swarm-describe-file-input"
              onChange={(event) => {
                void onAttach(event.target.files);
                event.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              title="Or drop a .txt or .md file on the box"
              disabled={attachDisabled}
              onClick={() => attachInput.current?.click()}
              data-testid="new-swarm-describe-attach"
            >
              <Paperclip aria-hidden />
              Attach .txt or .md
            </Button>
            <p
              id="new-swarm-describe-count"
              data-testid="new-swarm-describe-count"
              className={cn(
                "text-xs tabular-nums",
                descriptionTooLong
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            >
              {description.trim().length.toLocaleString()} /{" "}
              {SWARM_DESCRIPTION_MAX_CHARS.toLocaleString()}
            </p>
          </div>
          {attachError ? (
            <p
              role="alert"
              className="text-xs text-destructive"
              data-testid="new-swarm-describe-attach-error"
            >
              {attachError}
            </p>
          ) : null}
          {selectedPersonas.length > 0 ? (
            <ul
              aria-label="Attached personas"
              className="space-y-2"
              data-testid="new-swarm-attached-personas"
            >
              {selectedPersonas.map((persona) => (
                <li
                  key={persona._id}
                  className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/25 p-2.5"
                >
                  <PersonaPixelAvatar
                    seed={persona._id}
                    shapeIndex={persona.avatarShape}
                    paletteIndex={persona.avatarPalette}
                    size="sm"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {persona.name}
                    </p>
                    {persona.role ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {persona.role}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    aria-label={`Remove ${persona.name}`}
                    onClick={() => onTogglePersona(persona._id)}
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <div className="min-w-0 space-y-2 rounded-lg border border-border bg-card p-4 text-card-foreground">
          {targets}
        </div>
      </div>
      {children}
    </div>
  );
}
