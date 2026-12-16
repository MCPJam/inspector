import { useId, useRef, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { DialogFooter } from "@mcpjam/design-system/dialog";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { useJourneyRunLaunch } from "@/components/evals/use-eval-handlers";
import type { EvalSuite } from "@/components/evals/types";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import {
  formatRunCostEstimate,
  useJourneyRunCostEstimate,
} from "@/hooks/use-run-cost-estimate";
import { isHostedMode } from "@/lib/apis/mode-client";
import { convexErrMessage } from "@/lib/convex-error";
import { journeyRunSelection } from "@/lib/evals/journey-run-selection";

export function JourneyRunReview({
  projectId,
  suite,
  caseId,
  revisionId,
  revision,
  pinned,
  onStartingChange,
  onBack,
}: {
  projectId: string;
  suite: EvalSuite;
  caseId: string;
  revisionId: string;
  revision: number;
  pinned: boolean;
  onStartingChange: (starting: boolean) => void;
  onBack: () => void;
}) {
  const environmentLabel = useId();
  const canReview = isHostedMode() && pinned;
  const environments = useProjectEnvironments(canReview ? projectId : null);
  const targets = environments?.filter(
    ({ environmentId }) => suite.environmentIds?.includes(environmentId),
  );
  const [environmentId, setEnvironmentId] = useState("");
  const target = targets?.find((row) => row.environmentId === environmentId);
  const selection = canReview && target
    ? journeyRunSelection(suite._id, target.environmentId, caseId, revisionId)
    : null;
  const [refresh, setRefresh] = useState(0);
  const quote = useJourneyRunCostEstimate(selection, target?.revision, refresh);
  const capability = quote.estimate?.journeyCapability;
  const [failure, setFailure] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const lock = useRef(false);
  // Retrying this selection after a lost response must recover the same run.
  const startRun = useJourneyRunLaunch(projectId);
  const retry = useRef<{ selection: string; key: string } | null>(null);
  const blockedReason = !isHostedMode()
    ? "Open this Journey on hosted MCPJam to run it."
    : !pinned
      ? "This case no longer uses the selected revision. Go back and choose a pinned case."
      : !targets
        ? "Loading Benchmark environments…"
        : !targets.length
          ? "Add a saved environment with a supported Journey target to this Benchmark."
          : !target
            ? "Choose one environment to review its setup."
            : quote.error ??
              (quote.status === "ready" && capability?.available !== true
                ? "Couldn’t confirm Journey support for this environment. Choose another environment or select Refresh estimate."
                : quote.estimate?.coverage === "none"
                  ? "Couldn’t estimate usage for this environment. Select Refresh estimate to try again."
                  : null);

  const start = async () => {
    if (lock.current || !selection || !capability?.available || blockedReason) return;
    const signature = JSON.stringify(selection);
    if (retry.current?.selection !== signature) {
      retry.current = { selection: signature, key: crypto.randomUUID() };
    }
    lock.current = true;
    setStarting(true);
    onStartingChange(true);
    setFailure(null);
    try {
      await startRun(selection, retry.current.key);
    } catch (error) {
      setFailure(convexErrMessage(error, "Couldn’t start this Journey. Review the setup and try again."));
      setRefresh((value) => value + 1);
    } finally {
      lock.current = false;
      setStarting(false);
      onStartingChange(false);
    }
  };

  return (
    <>
      <div className="grid min-w-0 gap-4">
        <div className="min-w-0 space-y-2">
          <Label htmlFor={environmentLabel}>Environment</Label>
          <Select
            value={target?.environmentId ?? ""}
            onValueChange={(id) => {
              setEnvironmentId(id);
              setFailure(null);
            }}
            disabled={!targets?.length || starting}
          >
            <SelectTrigger id={environmentLabel} className="w-full min-w-0">
              <SelectValue placeholder="Choose an environment" />
            </SelectTrigger>
            <SelectContent>
              {targets?.map((row) => (
                <SelectItem key={row.environmentId} value={row.environmentId}>
                  {row.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="text-muted-foreground">Journey revision</dt>
            <dd>Revision {revision}</dd>
          </div>
          {target && (
            <div>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="break-words">{target.name} · revision {target.revision}</dd>
            </div>
          )}
          {selection && (
            <div>
              <dt className="text-muted-foreground">Estimated usage · 1 iteration</dt>
              <dd>{formatRunCostEstimate(quote)}</dd>
            </div>
          )}
          {capability && (
            <div>
              <dt className="text-muted-foreground">Goal grading</dt>
              <dd>
                {capability.goalCompletion.role === "required" ? "Required" : "Advisory"}
                {" · "}
                {new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 2 })
                  .format(capability.goalCompletion.threshold)} threshold
              </dd>
            </div>
          )}
        </dl>
        {capability && (
          <p className="rounded-md border bg-muted p-3 text-sm">
            {"reference" in capability
              ? "This run uses the saved Journey reference server."
              : "This run can write to its isolated mock. Use test data."}
          </p>
        )}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        {blockedReason && (
          <div className="space-y-2">
            <p role={quote.error ? "alert" : "status"} className="text-sm">
              {blockedReason}
            </p>
            {selection && quote.status !== "loading" && (
              <Button variant="outline" size="sm" onClick={() => setRefresh((value) => value + 1)}>
                Refresh estimate
              </Button>
            )}
          </div>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={starting} onClick={onBack}>
          Back
        </Button>
        <Button onClick={start} disabled={starting || !capability?.available || !!blockedReason}>
          {starting ? "Starting…" : "Run"}
        </Button>
      </DialogFooter>
    </>
  );
}
