import { useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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

export type SwarmPersonaIdentity = {
  name: string;
  role: string;
  notes: string;
};

export type SwarmPersona = SwarmPersonaIdentity & {
  _id: string;
  personaId: string;
  avatarShape?: number;
  avatarPalette?: number;
};

export function SwarmPersonaWorkspace({
  persona,
  personas,
  running,
  autoEditName,
  creating,
  configurationRequested,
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
  configurationRequested: boolean;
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
  const [tab, setTab] = useState("configuration");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const titleTrigger = useRef<HTMLButtonElement>(null);
  const [drafts, setDrafts] = useState<Record<string, Partial<SwarmPersonaIdentity>>>({});
  const [saving, setSaving] = useState(false);
  const setDraft = (draft: Partial<SwarmPersonaIdentity>) =>
    setDrafts((current) => ({ ...current, [persona._id]: draft }));
  const activeTab = configurationRequested ? "configuration" : tab;
  const position = personas.findIndex((item) => item._id === persona._id) + 1;

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 max-w-full items-start gap-3">
          <PersonaAvatarLookPicker
            seed={persona._id}
            avatarShape={persona.avatarShape}
            avatarPalette={persona.avatarPalette}
            state={running ? "running" : "idle"}
            onSave={onSaveLook}
          />
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={titleTrigger}
                    variant="ghost"
                    className="h-auto max-w-full justify-start px-0 py-0.5 text-left text-xl font-semibold tracking-tight whitespace-normal"
                    aria-description={`Switch persona. Persona ${position} of ${personas.length}.`}
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {persona.name}
                    </span>
                    <span
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground"
                      aria-hidden="true"
                    >
                      <span className="text-xs font-normal tracking-normal tabular-nums">
                        {position} / {personas.length}
                      </span>
                      <ChevronDown className="size-4" />
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto"
                >
                  <DropdownMenuRadioGroup
                    value={persona._id}
                    onValueChange={onSelect}
                  >
                    {personas.map((item) => (
                      <DropdownMenuRadioItem
                        key={item._id}
                        value={item._id}
                        className="[overflow-wrap:anywhere]"
                      >
                        {item.name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </h2>
            {persona.role && (
              <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {persona.role}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
      <Tabs value={activeTab} onValueChange={setTab}>
        <TabsList aria-label="Persona view">
          <TabsTrigger value="configuration" className="flex-none">
            Configuration
          </TabsTrigger>
          <TabsTrigger value="conversations" className="flex-none">
            Conversations
          </TabsTrigger>
        </TabsList>
        <TabsContent
          value="configuration"
          forceMount
          className="space-y-6 pt-4 data-[state=inactive]:hidden"
        >
          <PersonaConfiguration
            key={persona._id}
            persona={persona}
            autoEditName={autoEditName}
            draft={drafts[persona._id] ?? {}}
            setDraft={setDraft}
            saving={saving}
            setSaving={setSaving}
            onSave={onSave}
          />
          {goals}
        </TabsContent>
        <TabsContent value="conversations" className="pt-4">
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
            titleTrigger.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete persona?</AlertDialogTitle>
            <AlertDialogDescription>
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

function PersonaConfiguration({
  persona,
  autoEditName,
  draft,
  setDraft,
  saving,
  setSaving,
  onSave,
}: {
  persona: SwarmPersona;
  autoEditName: boolean;
  draft: Partial<SwarmPersonaIdentity>;
  setDraft: (draft: Partial<SwarmPersonaIdentity>) => void;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onSave: (patch: Partial<SwarmPersonaIdentity>) => Promise<void>;
}) {
  const formId = useId();
  const [saveError, setSaveError] = useState<string>();
  const fields = {
    name: persona.name,
    role: persona.role,
    notes: persona.notes ?? "",
    ...draft,
  };
  const changed = (["name", "role", "notes"] as const).filter(
    (field) => fields[field].trim() !== (persona[field] ?? "").trim(),
  );
  const setField = (field: keyof SwarmPersonaIdentity, value: string) => {
    setSaveError(undefined);
    setDraft({ ...draft, [field]: value });
  };
  const form = useRef<HTMLFormElement>(null);
  const finish = () => {
    setSaveError(undefined);
    setDraft({});
    form.current?.focus();
  };

  return (
    <form
      ref={form}
      tabIndex={-1}
      aria-label="Persona configuration"
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !changed.length || !fields.name.trim()) return;
        if (changed.includes("role") && !fields.role.trim()) {
          setSaveError("Enter a role before saving.");
          return;
        }
        const patch: Partial<SwarmPersonaIdentity> = {};
        for (const field of changed) patch[field] = fields[field].trim();
        setSaveError(undefined);
        setSaving(true);
        try {
          await onSave(patch);
          finish();
        } catch {
          setSaveError("Couldn’t save persona changes. Try again.");
        } finally {
          setSaving(false);
        }
      }}
    >
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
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
                onChange={(event) => setField(field, event.target.value)}
              />
            </div>
          ))}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${formId}-context`}>Use cases &amp; context</Label>
          <TextareaAutosize
            id={`${formId}-context`}
            aria-label="Use cases and context"
            value={fields.notes}
            onChange={(event) => setField("notes", event.target.value)}
            minRows={4}
            maxRows={10}
            className="resize-none text-sm leading-relaxed"
          />
        </div>
      </fieldset>
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
      {changed.length > 0 && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={finish}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={saving || !fields.name.trim()}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      )}
    </form>
  );
}
