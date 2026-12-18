import { useId, useMemo, useRef, useState } from "react";
import { ConvexError } from "convex/values";
import { Button } from "@mcpjam/design-system/button";
import { DialogFooter } from "@mcpjam/design-system/dialog";
import { Label } from "@mcpjam/design-system/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@mcpjam/design-system/select";
import { useJourneyRunLaunch } from "@/components/evals/use-eval-handlers";
import { useEnvironmentLabelContext } from "@/components/project-environments/use-environment-label-context";
import { environmentLabelsById } from "@/lib/environment-label";
import type { EvalSuite } from "@/components/evals/types";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { formatRunCostEstimate, useJourneyRunCostEstimate } from "@/hooks/use-run-cost-estimate";
import { isHostedMode } from "@/lib/apis/mode-client";
import { isModelFree, type TestStep } from "@/shared/steps";
import { resolveCaseSuccessPredicates } from "@/shared/eval-matching";
import type { BenchmarkCase } from "./authoring/journey-pin-api";
import { JourneyTestAccounts } from "./authoring/persona-test-accounts";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import {
  journeyRunAttemptScope, journeyRunSelection, type JourneyRunAttempt,
  readJourneyRunAttempt, saveJourneyRunAttempt,
} from "@/lib/evals/journey-run-selection";

const launchRefusals = new Map([
  ["JOURNEY_STALE_PIN", "The Benchmark changed. Go back and review the Journey revision."],
  ["JOURNEY_REQUIRED_JUDGE_UNAVAILABLE", "Required goal grading is unavailable. Choose another environment or restore grading."],
  ["JOURNEY_ACCESS_DENIED", "You don’t have access to run this Journey. Ask a project admin for access."],
  ["JOURNEY_UNSUPPORTED_LAUNCH", "This setup doesn’t support this Journey. Choose another environment or scripted Journey."],
  ["JOURNEY_ISOLATION_BUSY", "This environment is busy. Wait for the other run to finish or choose another environment."],
  ["JOURNEY_ISOLATION_UNAVAILABLE", "Couldn’t set up isolation for this environment. Choose another environment or try again later."],
  ["IDEMPOTENCY_CONFLICT", "This request conflicts with an earlier launch. Check the Benchmark run history before starting another run."],
]);

function launchRefusal(error: unknown) {
  if (!(error instanceof Error)) return;
  const data = error instanceof ConvexError ? error.data : null;
  if (data?.code === "billing_limit_reached" || data?.code === "billing_feature_not_included") {
    // The shared formatter falls back to the payload message for incomplete billing details.
    const message = "This plan doesn’t allow this run. Check Billing or ask an organization owner.";
    return getBillingErrorMessage(new ConvexError({ ...data, message }), message);
  }
  if (!("code" in error) || typeof error.code !== "string") return;
  if (error.code === "JOURNEY_STALE_PIN" && "reason" in error && error.reason === "JOURNEY_CAPABILITY_CHANGED") {
    return "The environment or grading changed. Review the updated estimate before selecting Run.";
  }
  return launchRefusals.get(error.code);
}

export function JourneyRunReview({
  projectId, suite, caseId, revisionId, revision,
  persona,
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
  persona: { personaRefId: string; name: string };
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
  const reviewProjectId = canReview ? projectId : null;
  const environments = useProjectEnvironments(reviewProjectId, { includeAdhoc: true });
  const labelContext = useEnvironmentLabelContext(reviewProjectId, environments);
  const labels = useMemo(
    () => environmentLabelsById(environments ?? [], labelContext),
    [environments, labelContext],
  );
  const targets = environments?.filter((row) => suite.environmentIds?.includes(row.environmentId));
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
      ? "This Benchmark no longer uses the selected revision. Go back and review the Journey."
      : !targets
        ? "Loading Benchmark environments…"
        : !targets.length
          ? "Add a saved environment with a supported Journey target to this Benchmark."
          : !target
            ? attempt
              ? "The original environment isn’t available. Discard the attempt to choose another."
              : "Choose one environment to review its setup."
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
  const perform = async (action: "check" | "run") => {
    if (lock.current || !hosted) return;
    lock.current = true;
    setStarting(true);
    onStartingChange(true);
    setFailure(null);
    setCheckedKey(null);
    try {
      if (action === "check") {
        if (!attempt) return;
        if (!(await launch.recover(suite._id, attempt.key))) {
          setCheckedKey(attempt.key);
          setRefresh((value) => value + 1);
          return;
        }
      } else {
        if (awaitingConfirmation || !canStart || !selection || !capability) return;
        const next = attempt ?? { environmentId: selection.environmentId, key: crypto.randomUUID() };
        remember(next);
        await launch.start(selection, next.key, capability);
      }
      remember(null);
    } catch (error) {
      if (action === "check") {
        return setFailure("Couldn’t check for the run. Verify your Benchmark access, then select Check for run again.");
      }
      const refusal = launchRefusal(error);
      if (!refusal) return setFailure("Couldn’t confirm the launch. Select Check for run to look it up.");
      // A refused retry doesn't settle the original launch.
      if (attempt) setCheckedKey(attempt.key);
      else remember(null);
      setRefresh((value) => value + 1);
      setFailure(refusal);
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
            disabled={!targets?.length || starting || !!attempt}
          >
            <SelectTrigger id={environmentLabel} className="w-full min-w-0">
              <SelectValue placeholder="Choose an environment" />
            </SelectTrigger>
            <SelectContent>
              {targets?.map((row) => (
                <SelectItem key={row.environmentId} value={row.environmentId}>
                  {labels.get(row.environmentId)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selection && !awaitingConfirmation && (
          <JourneyTestAccounts
            name={persona.name}
            scope={{
              projectId,
              suiteId: suite._id,
              environmentId: selection.environmentId,
              personaId: persona.personaRefId,
            }}
          />
        )}
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="text-muted-foreground">Journey revision</dt>
            <dd>Revision {revision}</dd>
          </div>
          {target && (
            <div>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="break-words">{labels.get(target.environmentId)} · revision {target.revision}</dd>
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
              Without Journey or Benchmark checks, this Journey must display a widget to pass.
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
        {attempt && !awaitingConfirmation && (
          <div className="space-y-2">
            <p role="status" className="text-sm">
              No run found yet. Discarding this attempt won’t cancel it. A new run could create a duplicate.
            </p>
            <Button variant="outline" size="sm" disabled={starting} onClick={() => {
              remember(null);
              setEnvironmentId("");
              setFailure(null);
              setRefresh((value) => value + 1);
            }}>Discard attempt</Button>
          </div>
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
        <Button variant="outline" disabled={starting} onClick={onBack}>Back</Button>
        {hosted && attempt && (
          <Button variant="outline" disabled={starting} onClick={() => perform("check")}>Check for run</Button>
        )}
        {!awaitingConfirmation && (
          <Button onClick={() => perform("run")} disabled={starting || !canStart}>Run</Button>
        )}
      </DialogFooter>
    </>
  );
}
