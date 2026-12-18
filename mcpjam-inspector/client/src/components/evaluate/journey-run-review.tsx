import { useId, useMemo, useRef, useState } from "react";
import { ConvexError } from "convex/values";
import isEqual from "fast-deep-equal";
import { Button } from "@mcpjam/design-system/button";
import { DialogFooter } from "@mcpjam/design-system/dialog";
import { FieldError } from "@mcpjam/design-system/field-error";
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
import { JOURNEY_TARGET_GUIDANCE } from "@/shared/journey-target-guidance";
import type { BenchmarkCase } from "./authoring/journey-pin-api";
import { JourneyTestAccounts } from "./authoring/persona-test-accounts";
import { TestAccountReview, useTestAccountReview } from "./test-account-review";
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
  ["IDEMPOTENCY_CONFLICT", "This request conflicts with an earlier launch. Check the Benchmark run history before starting another run."],
]);

type ReviewFailure = string | { unsupportedRevision: number };

function launchRefusal(error: unknown, environmentRevision?: number): ReviewFailure | undefined {
  if (!(error instanceof Error)) return;
  const data = error instanceof ConvexError ? error.data : null;
  if (data?.code === "billing_limit_reached" || data?.code === "billing_feature_not_included") {
    // The shared formatter falls back to the payload message for incomplete billing details.
    const message = "This plan doesn’t allow this run. Check Billing or ask an organization owner.";
    return getBillingErrorMessage(new ConvexError({ ...data, message }), message);
  }
  if (!("code" in error) || typeof error.code !== "string") return;
  if (error.code === "JOURNEY_ISOLATION_UNAVAILABLE" && environmentRevision !== undefined) {
    return { unsupportedRevision: environmentRevision };
  }
  if (error.code === "JOURNEY_STALE_PIN" && "reason" in error && error.reason === "JOURNEY_CAPABILITY_CHANGED") {
    return "The environment or grading changed. Review the updated estimate before selecting Run.";
  }
  return launchRefusals.get(error.code);
}

function isTestAccountScript(steps: TestStep[]) {
  const [call, check] = steps;
  if (call?.kind !== "toolCall" || call.toolName !== "complete_first" ||
    call.approval === "deny" || !isEqual(call.arguments, {})) return false;
  return steps.length === 1 || (
    steps.length === 2 && check.kind === "assert" &&
    isEqual(check.assertion, {
      type: "toolCalledWith", toolName: call.toolName, args: { args: {} },
    })
  );
}

export function JourneyRunReview({
  projectId, suite, caseId, revisionId, revision,
  persona,
  pinned,
  benchmarkRun,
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
  benchmarkRun?: boolean;
  steps: TestStep[];
  caseChecks?: Pick<BenchmarkCase, "predicates" | "successPredicates" | "suppressedSuiteStandardCheckIds">;
  onStartingChange: (starting: boolean) => void;
  onBack: () => void;
  onResult?: (suiteId: string, runId: string) => void;
}) {
  const environmentLabel = useId();
  const environmentError = useId();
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
  const [failure, setFailure] = useState<ReviewFailure | null>(null);
  const rejected = failure !== null && typeof failure !== "string" && failure.unsupportedRevision === target?.revision;
  const quote = useJourneyRunCostEstimate(awaitingConfirmation || rejected ? null : selection, target?.revision, refresh);
  const candidate = selection && target && !awaitingConfirmation &&
    (!attempt || attempt.reviewed) && isTestAccountScript(steps) &&
    (attempt?.reviewed || quote.status === "error" || quote.estimate?.coverage === "none" ||
      (quote.status === "ready" && !quote.estimate?.journeyCapability));
  const accountReview = useTestAccountReview(candidate && target ? {
    selection: { projectId, suiteId: suite._id, caseId, revisionId, environmentId },
    environmentRevision: target.revision,
    revision,
  } : null);
  const targetUnavailable = !!selection && !awaitingConfirmation && !accountReview &&
    (rejected || quote.journeyRefusal === "JOURNEY_ISOLATION_UNAVAILABLE");
  const capability = targetUnavailable || accountReview || attempt?.reviewed ? undefined : quote.estimate?.journeyCapability;
  const [starting, setStarting] = useState(false);
  const lock = useRef(false);
  const launch = useJourneyRunLaunch(projectId, onResult);
  const estimateRefusal = quote.journeyRefusal && launchRefusals.get(quote.journeyRefusal);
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
            : estimateRefusal ?? quote.error ??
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
        const lookupKey = attempt.reviewed ? `benchmark:${attempt.key}:0` : attempt.key;
        if (!(await launch.recover(suite._id, lookupKey))) {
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
      const refusal = launchRefusal(error, target?.revision);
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
            <SelectTrigger
              id={environmentLabel}
              className="w-full min-w-0"
              aria-invalid={targetUnavailable || undefined}
              aria-describedby={targetUnavailable ? environmentError : undefined}
            >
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
          <FieldError id={environmentError}>{targetUnavailable && JOURNEY_TARGET_GUIDANCE}</FieldError>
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
          {selection && !awaitingConfirmation && !targetUnavailable && !accountReview && (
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
        {accountReview && (
          <TestAccountReview
            {...accountReview}
            benchmark={benchmarkRun}
            attempt={attempt}
            remember={(next) => {
              setCheckedKey(null);
              remember(next);
            }}
            open={launch.open}
            onBusy={(busy) => {
              setStarting(busy);
              onStartingChange(busy);
            }}
          />
        )}
        {canReview && !accountReview && !awaitingConfirmation && !hasEffectiveChecks &&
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
        {typeof failure === "string" && failure !== blockedReason && !targetUnavailable && (
          <p role="alert" className="text-sm text-destructive">{failure}</p>
        )}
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
        {blockedReason && !accountReview && !awaitingConfirmation && !targetUnavailable && (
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
        {!awaitingConfirmation && !accountReview && (
          <Button onClick={() => perform("run")} disabled={starting || !canStart}>Run</Button>
        )}
      </DialogFooter>
    </>
  );
}
