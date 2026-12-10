import { useRef, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Textarea } from "@mcpjam/design-system/textarea";
import { cn } from "@mcpjam/design-system/cn";
import { Paperclip, SquarePen, Users, X } from "lucide-react";
import { RequiredMark } from "@/components/shared/required-mark";
import { SWARM_DESCRIPTION_MAX_CHARS } from "@/shared/swarm-description";
import { DESCRIBE_ATTACHMENT_ACCEPT } from "./describe-attachment";
import {
  PersonaPickerPopover,
  type PersonaPickerOption,
} from "./persona-picker-popover";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";

const SOURCE_BUTTON_CLASS =
  "h-auto min-h-15 justify-start gap-3 whitespace-normal border-border bg-card px-3 py-2.5 text-left text-base text-card-foreground shadow-none dark:border-border dark:bg-card [&_svg:not([class*='size-'])]:size-5";

export function NewSwarmDescribeStep({
  header,
  environment,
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
  environment: ReactNode;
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
  const emphasizeDescription =
    Boolean(description.trim()) || selectedPersonas.length === 0;

  return (
    <div
      className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-8"
      data-testid="new-swarm-describe-step"
    >
      {header}
      <div className="space-y-1.5">
        <h2 className="text-2xl font-medium tracking-[-0.02em] text-card-foreground">
          Create a swarm
        </h2>
        <p className="text-sm leading-relaxed text-foreground">
          See how simulated users complete tasks across clients.
        </p>
      </div>

      <div className="space-y-5">
        <section
          aria-labelledby="new-swarm-users-heading"
          className="min-w-0 space-y-2.5"
        >
          <h3
            id="new-swarm-users-heading"
            className="text-lg font-medium leading-tight text-card-foreground"
          >
            How do you want to add users?
            <RequiredMark />
          </h3>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2.5">
            <Button
              type="button"
              variant="outline"
              className={cn(
                SOURCE_BUTTON_CLASS,
                emphasizeDescription &&
                  "border-primary/60 bg-primary/5 dark:border-primary/60 dark:bg-primary/10",
              )}
              onClick={() => descriptionInput.current?.focus()}
            >
              <SquarePen
                aria-hidden
                className={
                  emphasizeDescription ? "text-primary" : "text-foreground"
                }
              />
              <span className="grid gap-0.5">
                <span className="font-medium">Write a description</span>
                <span className="text-sm font-normal text-foreground">
                  Generate personas and goals
                </span>
              </span>
            </Button>
            <PersonaPickerPopover
              personas={personas}
              open={personaPickerOpen}
              onOpenChange={setPersonaPickerOpen}
              groupLabel="Choose personas"
              triggerLabel="Use saved personas"
              triggerDescription="Pick from this project"
              triggerVariant="outline"
              triggerIcon={<Users aria-hidden className="text-foreground" />}
              triggerClassName={SOURCE_BUTTON_CLASS}
              triggerTestId="new-swarm-add-existing-personas"
              listTestId="new-swarm-existing-personas"
              mode={{
                kind: "toggle",
                selectedIds: selectedPersonas.map((persona) => persona._id),
                onToggle: onTogglePersona,
              }}
            />
          </div>
          <div
            className={cn(
              "overflow-hidden rounded-md border border-input bg-card focus-within:border-foreground/50 focus-within:ring-2 focus-within:ring-foreground/15",
              descriptionTooLong &&
                "border-destructive focus-within:border-destructive focus-within:ring-destructive/20",
              draggingFile && "border-dashed border-primary bg-primary/5",
            )}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              // An unclaimed file drop opens the file in place of the app.
              event.preventDefault();
              if (!attachDisabled) setDraggingFile(true);
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget;
              if (
                !(next instanceof Node) ||
                !event.currentTarget.contains(next)
              ) {
                setDraggingFile(false);
              }
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setDraggingFile(false);
              if (!attachDisabled) void onAttach(event.dataTransfer.files);
            }}
          >
            <Textarea
              ref={descriptionInput}
              id="new-swarm-describe"
              aria-label="User description"
              aria-describedby="new-swarm-describe-count"
              aria-invalid={descriptionTooLong || undefined}
              data-testid="new-swarm-describe-input"
              value={description}
              rows={3}
              placeholder="e.g. Finance ops reconciling payouts, and devs wiring up subscription billing."
              onChange={(event) => onDescriptionChange(event.target.value)}
              className="min-h-21 resize-y rounded-none border-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1.5">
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
                className="text-xs font-normal text-muted-foreground"
                title="Or drop a .txt or .md file on the box"
                disabled={attachDisabled}
                onClick={() => attachInput.current?.click()}
                data-testid="new-swarm-describe-attach"
              >
                <Paperclip className="size-3.5" aria-hidden />
                Attach .txt or .md
              </Button>
              <p
                id="new-swarm-describe-count"
                data-testid="new-swarm-describe-count"
                className={cn(
                  "pr-1 text-xs tabular-nums",
                  descriptionTooLong
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {description.trim().length.toLocaleString()} /{" "}
                {SWARM_DESCRIPTION_MAX_CHARS.toLocaleString()}
              </p>
            </div>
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
                    <p className="truncate text-sm font-medium text-card-foreground">
                      {persona.name}
                    </p>
                    {persona.role ? (
                      <p className="truncate text-xs text-foreground">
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
        {environment}
      </div>
      {children}
    </div>
  );
}
