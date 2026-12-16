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
import { isModelFree, type TestStep } from "@/shared/steps";
import { resolveCaseSuccessPredicates } from "@/shared/eval-matching";
import type { BenchmarkCase } from "./authoring/journey-pin-api";
import {
  journeyRunAttemptScope,
  journeyRunSelection,
  readJourneyRunAttempt,
  saveJourneyRunAttempt,
  type JourneyRunAttempt,
} from "@/lib/evals/journey-run-selection";

export function JourneyRunReview({
  projectId,
  suite,
  caseId,
  revisionId,
  revision,
  pinned,
  steps,
  caseChecks,
  onStartingChange,
  onBack,
  onResult,
}: {
  projectId: string;
  suite: EvalSuite;
  caseId: string;
  revisionId: string;
  revision: number;
  pinned: boolean;
  steps: TestStep[];
  caseChecks?: Pick<BenchmarkCase, "predicates" | "successPredicates" | "suppressedSuiteStandardCheckIds">;
  onStartingChange: (starting: boolean) => void;
  onBack: () => void;
  onResult?: (suiteId: string, runId: string) => void;
}) {
  const environmentLabel = useId();
  const hosted = isHostedMode();
  const canReview = hosted && pinned;
  const hasEffectiveChecks = Boolean(resolveCaseSuccessPredicates({
    suiteDefaults: suite.defaultPredicates,
    envelope: caseChecks?.predicates,
    legacyCase: caseChecks?.successPredicates,
    suppressedSuiteStandardCheckIds: caseChecks?.suppressedSuiteStandardCheckIds,
  })?.length);
  const environments = useProjectEnvironments(canReview ? projectId : null);
  const targets = environments?.filter(
    ({ environmentId }) => suite.environmentIds?.includes(environmentId),
  );
  const scope = journeyRunAttemptScope(projectId, suite._id, caseId, revisionId);
  const [attempt, setAttempt] = useState(() => readJourneyRunAttempt(scope));
  const [environmentId, setEnvironmentId] = useState(attempt?.environmentId ?? "");
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const awaitingConfirmation = !!attempt && attempt.key !== checkedKey;
  const target = targets?.find((row) => row.environmentId === environmentId);
  const selection = canReview && target
    ? journeyRunSelection(suite._id, target.environmentId, caseId, revisionId)
    : null;
  const [refresh, setRefresh] = useState(0);
  const quote = useJourneyRunCostEstimate(awaitingConfirmation ? null : selection, target?.revision, refresh);
  const capability = quote.estimate?.journeyCapability;
  const [failure, setFailure] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const lock = useRef(false);
  const launch = useJourneyRunLaunch(projectId, onResult);
  const blockedReason = !hosted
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
              (quote.status === "error" || (quote.status === "ready" && capability?.available !== true)
                ? "Couldn’t confirm Journey support for this environment. Select Refresh estimate."
                : quote.estimate?.coverage === "none"
                  ? "Couldn’t estimate usage for this environment. Select Refresh estimate to try again."
                  : null);
  const canStart = selection && quote.status === "ready" && capability?.available && !blockedReason;

  const remember = (next: JourneyRunAttempt | null) => {
    saveJourneyRunAttempt(scope, next);
    setAttempt(next);
  };
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setStarting(true);
    onStartingChange(true);
    setFailure(null);
    try {
      await action();
    } finally {
      lock.current = false;
      setStarting(false);
      onStartingChange(false);
    }
  };

  const checkForRun = () => perform(async () => {
    if (!hosted || !attempt) return;
    try {
      if (await launch.recover(suite._id, attempt.key)) {
        remember(null);
      } else {
        setCheckedKey(attempt.key);
        setRefresh((value) => value + 1);
        setFailure("No run found yet. Select Check for run again, or review a new estimate before selecting Run.");
      }
    } catch {
      setFailure("Couldn’t check for the run. Verify your Benchmark access, then select Check for run again.");
    }
  });

  const start = () => perform(async () => {
    if (awaitingConfirmation || !canStart || !selection || !capability) return;
    const next = attempt ?? { environmentId: selection.environmentId, key: crypto.randomUUID() };
    remember(next);
    setCheckedKey(null);
    try {
      await launch.start(selection, next.key, capability);
      remember(null);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const reason = error instanceof Error && "reason" in error ? error.reason : undefined;
      if (code === "JOURNEY_STALE_PIN" || code === "JOURNEY_REQUIRED_JUDGE_UNAVAILABLE") {
        if (attempt) setCheckedKey(next.key);
        else remember(null);
        setRefresh((value) => value + 1);
        setFailure(reason === "JOURNEY_CAPABILITY_CHANGED"
          ? "The target or grading changed. Review the updated estimate before selecting Run."
          : code === "JOURNEY_REQUIRED_JUDGE_UNAVAILABLE"
            ? "Required goal grading is unavailable. Select Refresh estimate once grading is available."
            : "The Benchmark case changed. Go back and choose a pinned case.");
      } else {
        setFailure("Couldn’t confirm the launch. Select Check for run to look it up.");
      }
    }
  });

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
            disabled={!targets?.length || starting || !!attempt}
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
              {capability && (
                <dd>{"reference" in capability
                  ? `Reference ${capability.reference.version}`
                  : `Mock version ${capability.mockVersion}`}</dd>
              )}
            </div>
          )}
          {selection && !awaitingConfirmation && (
            <div>
              <dt className="text-muted-foreground">Estimated usage · 1 iteration</dt>
              <dd>{formatRunCostEstimate(quote)}</dd>
            </div>
          )}
          {capability && !awaitingConfirmation && (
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
        {canReview && !awaitingConfirmation && !hasEffectiveChecks &&
          isModelFree(steps) && steps.some((step) => step.kind === "toolCall") && (
            <p className="text-sm text-muted-foreground">
              Without case or Benchmark checks, this Journey must display a widget to pass.
            </p>
          )}
        {capability && !awaitingConfirmation && (
          <p className="rounded-md border bg-muted p-3 text-sm">
            {"reference" in capability
              ? "This run uses the saved Journey reference server."
              : "This run can write to its isolated mock. Use test data."}
          </p>
        )}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        {awaitingConfirmation && !starting && !failure && (
          <p role="status" className="text-sm">Select Check for run to see if your launch started.</p>
        )}
        {blockedReason && !awaitingConfirmation && (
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
        {hosted && attempt && (
          <Button variant="outline" disabled={starting} onClick={checkForRun}>Check for run</Button>
        )}
        {!awaitingConfirmation && (
          <Button onClick={start} disabled={starting || !canStart}>Run</Button>
        )}
      </DialogFooter>
    </>
  );
}
