import { useState } from "react";
import { useConvexAuth, useMutation } from "convex/react";
import { Mountain } from "lucide-react";
import { RadioGroup, RadioGroupItem } from "@mcpjam/design-system/radio-group";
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
import { useSoftQuery } from "@/hooks/use-soft-query";
import { useProjectServers } from "@/hooks/useProjects";
import { useAppNavigate } from "@/lib/app-navigation";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { convexErrMessage } from "@/lib/convex-error";
import { toast } from "@/lib/toast";
import { startClimb } from "./climb-api";
import { previewClimbPath } from "./climb-format";

export type ClimbServerOption = { id: string; name: string; isMock?: boolean };

/**
 * The button for a run page: shown only with climbs on. It offers the
 * project's servers the run used, found by name in the run's snapshot, or
 * every project server when the run recorded none.
 */
export function ClimbFromRunAction({
  preview,
  projectId,
  runId,
  findingId,
  serverNames,
}: {
  preview?: boolean;
  projectId: string | undefined;
  runId: string;
  findingId?: string;
  serverNames?: string[];
}) {
  const climbs = useFeatureFlagEnabled("climbs-enabled") === true;
  const { isAuthenticated } = useConvexAuth();
  const launch = useSoftQuery<boolean>(
    "climbs:experimentLaunchEnabled",
    preview && climbs && isAuthenticated && projectId ? { projectId } : "skip",
  );
  const enabled = climbs && (!preview || (!launch.error && launch.data === true));
  const { servers } = useProjectServers({
    projectId: enabled ? (projectId ?? null) : null,
    isAuthenticated,
  });
  if (!enabled || !projectId || !servers) return null;
  return (
    <ClimbFromRunButton
      findingId={findingId}
      previewSource={preview ? "Benchmark" : undefined}
      projectId={projectId}
      runId={runId}
      serverOptions={servers
        .filter((s) => !serverNames?.length || serverNames.includes(s.name))
        .map((s) => ({
          id: s._id,
          name: s.name,
          isMock: s.lifecycleScope === "mock",
        }))}
    />
  );
}

/**
 * Starts a climb from a reviewed eval run. Pass the run's servers; mocks are
 * left out of the picker. Renders nothing when no server can be climbed.
 */
export function ClimbFromRunButton({
  projectId,
  previewSource,
  runId,
  findingId,
  serverOptions,
}: {
  previewSource?: "Benchmark" | "Journey";
  projectId: string;
  runId: string;
  findingId?: string;
  serverOptions: ClimbServerOption[];
}) {
  const navigate = useAppNavigate();
  const start = useMutation(startClimb);
  const options = serverOptions.filter((s) => !s.isMock);
  const [open, setOpen] = useState(false);
  const [serverId, setServerId] = useState(options[0]?.id ?? "");
  const [objective, setObjective] = useState<"tokens" | "pass_rate">("pass_rate");
  const [busy, setBusy] = useState(false);
  if (options.length === 0) return null;

  const submit = async () => {
    setBusy(true);
    try {
      const climbId = await start({
        baselineRunId: runId,
        serverId,
        ...(previewSource && { projectId, objective, findingId }),
      });
      setOpen(false);
      navigate(previewSource ? previewClimbPath(projectId, climbId) : `/climbs/${climbId}`);
    } catch (error) {
      // The backend says which check failed and what to pick instead.
      toast.error(convexErrMessage(error, "Could not start the climb. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Mountain /> {findingId ? "Start experiment" : "Climb from this run"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{findingId ? "Start experiment from this finding" : "Climb from this run"}</DialogTitle>
            <DialogDescription>
              Choose the server to improve. Each round reruns this {previewSource ?? "suite"} against a mock of it.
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
          {previewSource && (
            <fieldset className="space-y-2 text-sm">
              <legend className="font-medium">What should improve?</legend>
              <RadioGroup
                aria-label="Objective"
                value={objective}
                onValueChange={(key) => {
                  if (key === "tokens" || key === "pass_rate") setObjective(key);
                }}
              >
                <label className="flex items-center gap-2">
                  <RadioGroupItem value="pass_rate" /> Higher pass rate
                </label>
                <label className="flex items-center gap-2">
                  <RadioGroupItem value="tokens" /> Lower tokens per task
                </label>
              </RadioGroup>
              <p className="text-xs text-muted-foreground">
                Check that passing cases stay healthy and graded goals still pass.
                {findingId && " The finding explains why you’re testing. Review the traces to verify the fix."}
              </p>
            </fieldset>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={busy || !options.some((s) => s.id === serverId)} onClick={submit}>
              Start climb
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
