import { useState } from "react";
import { useMutation } from "convex/react";
import { Mountain } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { useAppNavigate } from "@/lib/app-navigation";
import { toast } from "@/lib/toast";
import { startClimb } from "./climb-api";

export type ClimbServerOption = { id: string; name: string; isMock?: boolean };

/**
 * Starts a climb from a reviewed eval run. Pass the run's servers; mocks are
 * left out of the picker. Renders nothing when no server can be climbed.
 */
export function ClimbFromRunButton({
  runId,
  serverOptions,
}: {
  projectId: string;
  runId: string;
  serverOptions: ClimbServerOption[];
}) {
  const navigate = useAppNavigate();
  const start = useMutation(startClimb);
  const options = serverOptions.filter((s) => !s.isMock);
  const [open, setOpen] = useState(false);
  const [serverId, setServerId] = useState(options[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  if (options.length === 0) return null;

  const submit = async () => {
    setBusy(true);
    try {
      const climbId = await start({ baselineRunId: runId, serverId });
      setOpen(false);
      navigate(`/climbs/${climbId}`);
    } catch {
      toast.error("Could not start the climb. Check that the run finished, then try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Mountain /> Climb from this run
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Climb from this run</DialogTitle>
            <DialogDescription>
              Choose the server to improve. Each round reruns this suite against a mock of it.
            </DialogDescription>
          </DialogHeader>
          <Select value={serverId} onValueChange={setServerId}>
            <SelectTrigger aria-label="Server">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={busy || !serverId} onClick={submit}>
              Start climb
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
