import { FieldError } from "@mcpjam/design-system/field-error";
import { useId, useState } from "react";
import { useMutation } from "convex/react";
import {
  describeConvexFailure,
  formatSupportReference,
} from "@/lib/convex-error";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { authoringApi, type Goal, type Persona } from "./authoring-api";

export function personaLimitErrors({ name, role, notes }: Pick<Persona, "name" | "role" | "notes">) {
  return {
    name: name.trim().length > 120 ? "Shorten the name to 120 characters or fewer." : "",
    role: role.trim().length > 120 ? "Shorten the role to 120 characters or fewer." : "",
    notes: notes.trim().length > 2000 ? "Shorten the context to 2,000 characters or fewer." : "",
  };
}

export function AuthoringForm({
  projectId,
  persona,
  goal,
  onCreated,
  clients,
  onClose,
}: {
  projectId: string;
  persona?: Persona;
  goal?: Goal;
  onCreated?: (persona: Persona) => void;
  clients: { _id: string; name: string }[];
  onClose: () => void;
}) {
  const id = useId();
  const createPersona = useMutation(authoringApi.createPersona);
  const createGoal = useMutation(authoringApi.createGoal);
  const updateGoal = useMutation(authoringApi.updateGoal);
  const [name, setName] = useState(goal?.name ?? "");
  const [role, setRole] = useState("");
  const [description, setDescription] = useState(goal?.goal ?? "");
  const [client, setClient] = useState(
    clients.length === 1 ? clients[0]._id : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const errors = personaLimitErrors({ name, role, notes: description });
  if (persona && description.trim().length > 1000)
    errors.notes = "Shorten the goal to 1,000 characters or fewer.";
  const limitError = Object.values(errors).some(Boolean);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {goal
              ? "Edit goal"
              : persona
                ? `New goal for ${persona.name}`
                : "New persona"}
          </DialogTitle>
          <DialogDescription>
            {goal
              ? "Changes apply to this goal. Saved Journey revisions stay the same."
              : persona
                ? "Describe what this person wants to accomplish. Saving does not start a session."
                : "Give your evals a person, a perspective and a reason to use your app."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (limitError) return;
            setSaving(true);
            setError("");
            try {
              if (goal) {
                await updateGoal({
                  journeyRefId: goal._id,
                  ...(name.trim() !== (goal.name ?? "") && {
                    name: name.trim(),
                  }),
                  ...(description.trim() !== goal.goal && {
                    goal: description.trim(),
                  }),
                });
              } else if (persona)
                await createGoal({
                  projectId,
                  personaRefId: persona._id,
                  goal: description.trim(),
                  hostIds: [client],
                  config: { sessionsPerTarget: 1, maxTurns: 10 },
                });
              else {
                const created = await createPersona({
                  projectId,
                  personaId: crypto.randomUUID(),
                  name: name.trim(),
                  role: role.trim(),
                  notes: description.trim(),
                });
                onCreated?.(created);
              }
              onClose();
            } catch (cause) {
              const fallback = persona
                ? "Couldn't save this goal. Try again."
                : "Couldn't save this persona. Try again.";
              const { refusal, message, requestId } = describeConvexFailure(
                cause,
                fallback,
              );
              const reference = requestId
                ? ` ${formatSupportReference(requestId)}`
                : "";
              setError(refusal ? message : fallback + reference);
            } finally {
              setSaving(false);
            }
          }}
        >
          {(!persona || goal) && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-name`}>{goal ? "Goal name (optional)" : "Name"}</Label>
              <Input
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? `${id}-name-error` : undefined}
                id={`${id}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required={!goal}
                disabled={saving}
              />
              <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
            </div>
          )}
          {!persona && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-role`}>Role</Label>
              <Input
                aria-invalid={errors.role ? true : undefined}
                aria-describedby={errors.role ? `${id}-role-error` : undefined}
                id={`${id}-role`}
                value={role}
                onChange={(e) => setRole(e.target.value)}
                required
                disabled={saving}
                placeholder="e.g. First-time customer"
              />
              <FieldError id={`${id}-role-error`}>{errors.role}</FieldError>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor={`${id}-description`}>
              {persona ? "Goal" : "Background"}
            </Label>
            <Textarea
              className="max-h-40 overflow-y-auto"
              aria-invalid={errors.notes ? true : undefined}
              aria-describedby={errors.notes ? `${id}-description-error` : undefined}
              id={`${id}-description`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
              disabled={saving}
              rows={4}
              placeholder={
                persona
                  ? "What does this person want to accomplish?"
                  : "What do they know, need and care about?"
              }
            />
            <FieldError id={`${id}-description-error`}>{errors.notes}</FieldError>
          </div>
          {persona && !goal && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-client`}>Client</Label>
              <Select
                value={client}
                onValueChange={setClient}
                disabled={saving || !clients.length}
              >
                <SelectTrigger id={`${id}-client`}>
                  <SelectValue placeholder="Choose a client" />
                </SelectTrigger>
                <SelectContent>
                  {clients.map((item) => (
                    <SelectItem key={item._id} value={item._id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {clients.length
                  ? "Choose the client for this goal. Nothing runs when you save."
                  : "Add a client in Clients before saving a goal."}
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                saving ||
                limitError ||
                !description.trim() ||
                (goal
                  ? name.trim() === (goal.name ?? "") &&
                    description.trim() === goal.goal
                  : persona
                    ? !client
                    : !name.trim() || !role.trim())
              }
            >
              {saving ? "Saving…" : persona ? "Save goal" : "Save persona"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
