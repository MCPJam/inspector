import { useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis, MessageSquare, Plus, Sparkles, Trash2, UserRound } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { TextareaAutosize } from "@/components/ui/textarea-autosize";
import { toast } from "@/lib/toast";
import { PersonaAvatarLookPicker } from "./persona-avatar-look-picker";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";
import { PERSONA_TEXT_LIMITS, textLimitError } from "./swarm-text-limits";

const personaTabClassName =
  "relative -mb-px h-10 flex-none rounded-none border-0 border-b-2 px-1 py-2 text-muted-foreground hover:text-foreground data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-primary dark:data-[state=active]:bg-transparent";

export type SwarmPersonaIdentity = {
  name: string;
  role: string;
  notes: string;
};

type ProfileDraft = Partial<
  Record<keyof SwarmPersonaIdentity, { value: string; edited: boolean }>
>;

export type SwarmPersona = SwarmPersonaIdentity & {
  _id: string;
  personaId: string;
  avatarShape?: number;
  avatarPalette?: number;
};

export function PersonaProfileForm({
  persona,
  autoEditName = false,
  draftGuard,
  validate,
  onSave,
}: {
  persona: SwarmPersona;
  autoEditName?: boolean;
  draftGuard?: (discard: () => void, saving: boolean) => ReactNode;
  validate?: (fields: SwarmPersonaIdentity) => Partial<SwarmPersonaIdentity>;
  onSave: (patch: Partial<SwarmPersonaIdentity>) => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Record<string, ProfileDraft>>({});
  const [saving, setSaving] = useState(false);
  const setDraft = (draft: ProfileDraft) =>
    setDrafts((current) => ({ ...current, [persona._id]: draft }));

  const formId = useId();
  const [saveError, setSaveError] = useState<{ personaId: string; message: string }>();
  const draft = drafts[persona._id];
  const saved = { name: persona.name, role: persona.role, notes: persona.notes ?? "" };
  const fields = { ...saved };
  for (const field of ["name", "role", "notes"] as const) {
    const entry = draft?.[field];
    // Preserve whitespace while typing without masking a later server update.
    if (entry && (entry.edited || entry.value.trim() === saved[field].trim())) {
      fields[field] = entry.value;
    }
  }
  const customErrors = validate?.(fields);
  const error = saveError?.personaId === persona._id && saveError.message;
  const changed = (["name", "role", "notes"] as const).filter(
    (field) => fields[field].trim() !== saved[field].trim(),
  );
  const fieldErrors = {
    name: customErrors?.name || textLimitError(fields.name, PERSONA_TEXT_LIMITS.name),
    role: customErrors?.role || textLimitError(fields.role, PERSONA_TEXT_LIMITS.role),
    notes: customErrors?.notes || textLimitError(fields.notes, PERSONA_TEXT_LIMITS.notes),
  };
  const overLimit = Object.values(fieldErrors).some(Boolean);
  const setField = (field: keyof SwarmPersonaIdentity, value: string) => {
    setSaveError(undefined);
    const next = { ...draft };
    if (value === saved[field]) delete next[field];
    else next[field] = { value, edited: value.trim() !== saved[field].trim() };
    setDraft(next);
  };
  const resetProfile = (target: HTMLFormElement | null) => {
    setSaveError(undefined);
    setDraft({});
    target?.focus();
  };

  return (
    <form
      key={persona._id}
      tabIndex={-1}
      aria-labelledby={`${formId}-profile`}
      className="space-y-3 rounded-lg border border-border bg-background p-4 dark:bg-muted/45"
      onSubmit={async (event) => {
        event.preventDefault();
        const submittedForm = event.currentTarget;
        if (saving || !changed.length || !fields.name.trim() || overLimit) return;
        if (changed.includes("role") && !fields.role.trim()) {
          setSaveError({ personaId: persona._id, message: "Enter a role before saving." });
          return;
        }
        const patch: Partial<SwarmPersonaIdentity> = {};
        for (const field of changed) patch[field] = fields[field].trim();
        setSaveError(undefined);
        setSaving(true);
        try {
          await onSave(patch);
          resetProfile(submittedForm);
        } catch {
          setSaveError({ personaId: persona._id, message: "Couldn’t save persona changes. Try again." });
        } finally {
          setSaving(false);
        }
      }}
    >
      {(changed.length > 0 || saving) && draftGuard?.(() => resetProfile(null), saving)}
      <h3 id={`${formId}-profile`} className="text-base font-semibold">Persona profile</h3>
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          {(["name", "role"] as const).map((field) => (
            <div className="space-y-1.5" key={field}>
              <Label htmlFor={`${formId}-${field}`}>
                {field === "name" ? "Name" : "Role"}
              </Label>
              <Input
                id={`${formId}-${field}`}
                value={fields[field]}
                autoFocus={field === "name" && autoEditName}
                required={field === "name"}
                aria-invalid={fieldErrors[field] !== null}
                aria-describedby={fieldErrors[field] ? `${formId}-${field}-error` : undefined}
                onChange={(event) => setField(field, event.target.value)}
              />
              <FieldError id={`${formId}-${field}-error`}>{fieldErrors[field]}</FieldError>
            </div>
          ))}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${formId}-context`}>Use cases &amp; context</Label>
          <TextareaAutosize
            id={`${formId}-context`}
            aria-label="Use cases and context"
            value={fields.notes}
            aria-invalid={fieldErrors.notes !== null}
            aria-describedby={fieldErrors.notes ? `${formId}-context-error` : undefined}
            onChange={(event) => setField("notes", event.target.value)}
            minRows={3}
            maxRows={10}
            className="resize-none text-sm leading-relaxed"
          />
          <FieldError id={`${formId}-context-error`}>{fieldErrors.notes}</FieldError>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {changed.length > 0 && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={(event) => resetProfile(event.currentTarget.form)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={saving || !fields.name.trim() || overLimit}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      )}
    </form>
  );
}

export function SwarmPersonaWorkspace({
  persona,
  personas,
  running,
  autoEditName,
  creating,
  tab,
  onTabChange,
  onSelect,
  onCreate,
  onGenerate,
  onSave,
  onSaveLook,
  onDelete,
  goals,
  conversations,
}: {
  persona: SwarmPersona;
  personas: SwarmPersona[];
  running: boolean;
  autoEditName: boolean;
  creating: boolean;
  tab: string;
  onTabChange: (tab: string) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onGenerate: () => void;
  onSave: (patch: Partial<SwarmPersonaIdentity>) => Promise<void>;
  onSaveLook: (look: {
    avatarShape: number;
    avatarPalette: number;
  }) => Promise<void>;
  onDelete: () => Promise<void>;
  goals: ReactNode;
  conversations: ReactNode;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 max-w-full items-center gap-3">
          <PersonaAvatarLookPicker
            key={persona._id}
            seed={persona._id}
            avatarShape={persona.avatarShape}
            avatarPalette={persona.avatarPalette}
            state={running ? "running" : "idle"}
            onSave={onSaveLook}
          />
          <div className="min-w-0">
            <h2 className="text-2xl font-bold tracking-tight [overflow-wrap:anywhere] sm:text-3xl">
              {persona.name}
            </h2>
            {persona.role && (
              <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {persona.role}
              </p>
            )}
          </div>
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={pickerTrigger}
                variant="outline"
                size="sm"
                className="min-w-0 max-w-64 shrink justify-start"
                aria-label={`Switch persona: ${persona.name}`}
              >
                <PersonaPickerIcon persona={persona} />
                <span className="truncate">{persona.name}</span>
                <ChevronDown aria-hidden="true" className="ml-auto" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto"
            >
              <DropdownMenuLabel className="font-normal text-muted-foreground">
                {personas.length} {personas.length === 1 ? "persona" : "personas"}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup value={persona._id} onValueChange={onSelect}>
                {personas.map((item) => (
                  <DropdownMenuRadioItem
                    key={item._id}
                    value={item._id}
                    className="[overflow-wrap:anywhere]"
                  >
                    <PersonaPickerIcon persona={item} />
                    <span>{item.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            disabled={creating}
            onClick={onCreate}
          >
            <Plus /> New persona
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label="Persona actions"
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onGenerate}>
                <Sparkles /> Generate persona
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setConfirmDelete(true)}
              >
                <Trash2 /> Delete persona
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <Tabs value={tab} onValueChange={onTabChange} className="gap-0">
        <TabsList aria-label="Persona view" className="flex h-auto w-full justify-start gap-2 rounded-none border-b border-border bg-transparent p-0 sm:gap-4">
          <TabsTrigger value="configuration" className={personaTabClassName}>
            <UserRound aria-hidden="true" />
            Configuration
          </TabsTrigger>
          <TabsTrigger value="conversations" className={personaTabClassName}>
            <MessageSquare aria-hidden="true" />
            Conversations
          </TabsTrigger>
        </TabsList>
        <TabsContent
          value="configuration"
          forceMount
          className="space-y-4 pt-5 data-[state=inactive]:hidden"
        >
          <PersonaProfileForm persona={persona} autoEditName={autoEditName} onSave={onSave} />
          {goals}
        </TabsContent>
        <TabsContent value="conversations" className="pt-5">
          {conversations}
        </TabsContent>
      </Tabs>
      <AlertDialog
        open={confirmDelete}
        onOpenChange={(open) => {
          if (!deleting) setConfirmDelete(open);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            pickerTrigger.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete persona?</AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere]">
              {persona.name} and its goals will be hidden. Past runs will remain
              available in Sessions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete();
                  setConfirmDelete(false);
                } catch {
                  toast.error("Couldn’t delete this persona. Try again.");
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {deleting ? "Deleting…" : "Delete persona"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PersonaPickerIcon({ persona }: { persona: SwarmPersona }) {
  return (
    <PersonaPixelAvatar
      seed={persona._id}
      shapeIndex={persona.avatarShape}
      paletteIndex={persona.avatarPalette}
      size="sm"
      className="[&>svg]:size-auto!"
    />
  );
}
