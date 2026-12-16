import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { convexErrMessage } from "@/lib/convex-error";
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
import { authoringApi, type Persona } from "./authoring-api";

export function AuthoringForm({
  projectId,
  persona,
  clients,
  onClose,
}: {
  projectId: string;
  persona?: Persona;
  clients: { _id: string; name: string }[];
  onClose: () => void;
}) {
  const id = useId();
  const createPersona = useMutation(authoringApi.createPersona);
  const createGoal = useMutation(authoringApi.createGoal);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [description, setDescription] = useState("");
  const [client, setClient] = useState(
    clients.length === 1 ? clients[0]._id : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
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
            {persona ? `New goal for ${persona.name}` : "New persona"}
          </DialogTitle>
          <DialogDescription>
            {persona
              ? "Describe what this person wants to accomplish. Saving does not start a session."
              : "Give your evals a person, a perspective and a reason to use your app."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setSaving(true);
            setError("");
            try {
              if (persona)
                await createGoal({
                  projectId,
                  personaRefId: persona._id,
                  goal: description.trim(),
                  hostIds: [client],
                  config: { sessionsPerTarget: 1, maxTurns: 10 },
                });
              else
                await createPersona({
                  projectId,
                  personaId: crypto.randomUUID(),
                  name: name.trim(),
                  role: role.trim(),
                  notes: description.trim(),
                });
              onClose();
            } catch (cause) {
              setError(
                convexErrMessage(
                  cause,
                  persona
                    ? "Couldn't save this goal. Try again."
                    : "Couldn't save this persona. Try again.",
                ),
              );
            } finally {
              setSaving(false);
            }
          }}
        >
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
          {persona && (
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
                !description.trim() ||
                (persona ? !client : !name.trim() || !role.trim())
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
