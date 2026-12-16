import { useId, useRef, useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@mcpjam/design-system/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { convexErrMessage } from "@/lib/convex-error";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import { benchmarkApi } from "./benchmark-api";

export function CreateBenchmarkDialog({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated: (suiteId: string) => void;
}) {
  const create = useMutation(benchmarkApi.create);
  const environments = useProjectEnvironments(projectId);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [environmentId, setEnvironmentId] = useState("later");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ fingerprint: string; key: string } | undefined>(
    undefined,
  );
  const lock = useRef(false);
  const nameId = useId();
  const environmentLabel = useId();
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!lock.current) setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button>New Benchmark</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New Benchmark</DialogTitle>
          <DialogDescription>
            Group Journeys and their saved runs. Choose an environment now or
            configure it before running.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim() || lock.current) return;
            lock.current = true;
            setSaving(true);
            setError("");
            const payload = {
              projectId,
              name: name.trim(),
              verdictPolicyVersion: 2,
              verdictPolicyDefaults: { repetitions: 1, passThreshold: 1 },
              verdictPolicyRolloutMode: "enforce",
              gradingEngine: { mode: "enforce" },
              judgeConfig: { goalCompletion: GOAL_COMPLETION_DEFAULTS },
              ...(environmentId !== "later"
                ? { environmentIds: [environmentId] }
                : {}),
            } satisfies Omit<FunctionArgs<typeof benchmarkApi.create>, "idempotencyKey">;
            const fingerprint = JSON.stringify(payload);
            if (request.current?.fingerprint !== fingerprint)
              request.current = { fingerprint, key: crypto.randomUUID() };
            try {
              const suite = await create({
                ...payload,
                idempotencyKey: request.current.key,
              });
              if (!suite || suite.projectId !== projectId)
                throw new Error(
                  "Couldn't open the new Benchmark. Close this dialog and reload Benchmarks.",
                );
              setOpen(false);
              onCreated(suite._id);
            } catch (cause) {
              setError(
                convexErrMessage(
                  cause,
                  "Couldn't create this Benchmark. Try again.",
                ),
              );
            } finally {
              lock.current = false;
              setSaving(false);
            }
          }}
          className="space-y-4"
        >
          <div className="space-y-2">
            <Label htmlFor={nameId}>Benchmark name</Label>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
              required
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={environmentLabel}>Environment</Label>
            <Select
              value={environmentId}
              onValueChange={setEnvironmentId}
              disabled={saving}
            >
              <SelectTrigger id={environmentLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="later">Configure later</SelectItem>
                {environments?.map((environment) => (
                  <SelectItem
                    key={environment.environmentId}
                    value={environment.environmentId}
                  >
                    {environment.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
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
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? "Creating…" : "Create Benchmark"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
