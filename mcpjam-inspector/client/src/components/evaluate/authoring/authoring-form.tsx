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

export function personaLimitError({ name, role, notes }: Pick<Persona, "name" | "role" | "notes">) {
  if (name.trim().length > 120) return "Shorten the name to 120 characters or fewer.";
  if (role.trim().length > 120) return "Shorten the role to 120 characters or fewer.";
  if (notes.trim().length > 2000) return "Shorten the persona context to 2,000 characters or fewer.";
  return "";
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
  const limitError = !persona
    ? personaLimitError({ name, role, notes: description })
    : name.trim().length > 120
      ? "Shorten the goal name to 120 characters or fewer."
      : description.trim().length > 1000
        ? "Shorten the goal to 1,000 characters or fewer."
        : "";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent>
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
          {goal && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-name`}>Goal name (optional)</Label>
              <Input
                id={`${id}-name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={saving}
              />
            </div>
          )}
          {!persona && (
            <>
              <div className="space-y-2">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  disabled={saving}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${id}-role`}>Role</Label>
                <Input
                  id={`${id}-role`}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  required
                  disabled={saving}
                  placeholder="e.g. First-time customer"
                />
              </div>
            </>
          )}
          <div className="space-y-2">
            <Label htmlFor={`${id}-description`}>
              {persona ? "Goal" : "Background"}
            </Label>
            <Textarea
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
          {(limitError || error) && (
            <p role="alert" className="text-sm text-destructive">
              {limitError || error}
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
                !!limitError ||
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
