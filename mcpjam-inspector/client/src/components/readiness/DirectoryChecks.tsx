import { useRef, useState, type ReactNode } from "react";
import { ArrowRight, LoaderCircle, Play } from "lucide-react";
import type { DirectoryFlow } from "@mcpjam/sdk/browser";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  knownDirectoryFieldIssues,
  useDirectorySubmission,
} from "@/hooks/use-directory-submission";
import {
  useProjectPlugin,
  useProjectPlugins,
} from "@/hooks/usePluginImportApi";
import { usePluginsEnabledState } from "@/hooks/usePluginsEnabled";
import {
  getDirectorySubmission,
  startDirectorySubmissionRun,
  updateDirectorySubmission,
  type SubmissionScope,
} from "@/lib/apis/directory-submissions-api";
import {
  getTestPlan,
  type TestPlanView,
} from "@/lib/apis/directory-test-plan-api";
import { dayOf } from "./AnswerOrigin";
import { checkProgress } from "./check-progress";
import { ReadinessCheckProgress } from "./ReadinessCheckProgress";
import { ReadinessCheckStart, ReadinessRunNotice } from "./ReadinessCheckStart";
import { ReadinessCheckResults } from "./ReadinessCheckResults";
import { PackagePicker } from "./ReadinessPackagePicker";
import type { SavedServer } from "./ReadinessPage";
import { sentenceOf } from "./error-sentence";
import { isConfirmed, recordConfirmed } from "./test-plan-consent";
import { TestPlanConsentDialog } from "./TestPlanConsentDialog";
import { useResultHistory } from "./use-readiness-check-records";

export function DirectoryChecks({
  projectId,
  server,
  flow,
  directoryName,
  renderHeader,
  statusStrip,
  progressStatus,
  submissionId,
  recordState,
  ensureSubmission,
  onRetry,
}: {
  projectId: string;
  server: SavedServer;
  flow: DirectoryFlow;
  directoryName: string;
  renderHeader: (runAction?: ReactNode) => ReactNode;
  statusStrip: ReactNode;
  progressStatus: ReactNode;
  submissionId?: string;
  recordState: "loading" | "ready" | "error";
  ensureSubmission: () => Promise<string>;
  onRetry: () => void;
}) {
  const session = useDirectorySubmission({
    projectId,
    submissionId: submissionId ?? null,
    server: server.server,
  });
  const [version, setVersion] = useState("");
  const [chosenPackage, setChosenPackage] = useState<string>();
  const [launching, setLaunching] = useState(false);
  const [pendingRun, setPendingRun] = useState<{
    id: string;
    previousId?: string;
  }>();
  const [consent, setConsent] = useState<{
    scope: SubmissionScope;
    selectedPackage?: { pluginId: string; pluginVersionId: string };
    plan: TestPlanView;
  }>();
  const [error, setError] = useState<string>();
  const [showProgress, setShowProgress] = useState(false);
  const starting = useRef(false);
  const { view, run } = session;
  const scope = submissionId ? { projectId, submissionId } : undefined;
  const enabled = usePluginsEnabledState();
  const isChatgpt = flow.directory === "openai";
  const plugins = useProjectPlugins(
    isChatgpt && enabled === true ? projectId : null,
  );
  const selectedPackage = chosenPackage ?? view?.pluginId;
  const packageId = plugins?.some((item) => item.pluginId === selectedPackage)
    ? selectedPackage
    : undefined;
  const plugin = useProjectPlugin(packageId);
  const versions =
    plugin?.versions.filter((entry) => entry.status === "ready") ?? [];
  const selectedVersion =
    version || (!chosenPackage ? view?.pluginVersionId : undefined);
  const versionId = versions.find(
    (entry) => entry.pluginVersionId === selectedVersion,
  )?.pluginVersionId;
  const resultsRunId = view?.resultsRunId ?? undefined;
  const history = useResultHistory(
    projectId,
    server.id,
    flow.directory,
    submissionId,
    resultsRunId,
  );
  const windowRun = run.run;
  const running =
    launching ||
    run.status === "running" ||
    Boolean(
      pendingRun &&
        pendingRun.id !== windowRun?.id &&
        (!windowRun || windowRun.id === pendingRun.previousId) &&
        run.status !== "error",
    );
  const refreshing =
    windowRun?.status === "completed" && windowRun.id !== resultsRunId;
  const failure =
    error ??
    session.error ??
    run.error ??
    (windowRun?.status === "failed"
      ? (windowRun.errorMessage ?? "Readiness checks did not finish. Select Retry checks to run them again.")
      : undefined);
  const answered = new Set(view?.answers.map(({ key }) => key));
  const steps = view?.steps.map((step) => {
    const fieldIssues = knownDirectoryFieldIssues(flow, step.fieldIssues, answered);
    return { ...step, fieldIssues, counts: { ...step.counts, toFix: fieldIssues.length } };
  });
  const totals = (steps ?? []).reduce(
    (sum, { counts }) => ({
      blockers: sum.blockers + counts.blockers,
      fields: sum.fields + counts.toFix,
      flags: sum.flags + counts.likelyFlags,
      unchecked: sum.unchecked + counts.notChecked,
      passed: sum.passed + counts.passed,
    }),
    { blockers: 0, fields: 0, flags: 0, unchecked: 0, passed: 0 },
  );
  const checkedAt =
    history?.checkedAt ??
    (windowRun?.id === resultsRunId ? windowRun?.updatedAt : undefined);
  const progress =
    history?.original &&
    checkProgress(
      history.original,
      view?.steps.flatMap(({ findings }) => findings) ?? [],
    );

  async function start(confirmed?: NonNullable<typeof consent>) {
    if (starting.current) return;
    starting.current = true;
    setError(undefined);
    setLaunching(true);
    setPendingRun(undefined);
    setConsent(undefined);
    try {
      const target = confirmed?.scope ?? {
        projectId,
        submissionId: await ensureSubmission(),
      };
      const plan = confirmed?.plan ?? (await getTestPlan(target));
      const selectedPackage = confirmed
        ? confirmed.selectedPackage
        : packageId && versionId
          ? { pluginId: packageId, pluginVersionId: versionId }
          : undefined;
      if (plan && !confirmed && !isConfirmed(target, plan.revision)) {
        setConsent({ scope: target, plan, selectedPackage });
        return;
      }
      if (selectedPackage) {
        const saved =
          view?.id === target.submissionId
            ? view
            : await getDirectorySubmission(target);
        // Findings are fresh only while the submission names the version graded.
        if (
          saved.pluginId !== selectedPackage.pluginId ||
          saved.pluginVersionId !== selectedPackage.pluginVersionId
        ) {
          const updated = await updateDirectorySubmission(target, {
            expectedRevision: saved.revision,
            plugin: selectedPackage,
          });
          session.adopt(updated);
        }
      }
      if (confirmed) recordConfirmed(confirmed.scope, confirmed.plan.revision);
      const receipt = await startDirectorySubmissionRun(
        target,
        `ui-check-run-${crypto.randomUUID()}`,
        selectedPackage?.pluginVersionId,
        plan?.revision,
      );
      setPendingRun({ id: receipt.runId, previousId: windowRun?.id });
      session.watchRun(receipt.runId);
    } catch (failure) {
      setError(`Could not start readiness checks. ${sentenceOf(failure)} Select Retry checks to start a new run.`);
    } finally {
      starting.current = false;
      setLaunching(false);
    }
  }

  const hasResults = Boolean(resultsRunId);
  const cancelled = windowRun?.status === "cancelled";
  const packageControls = isChatgpt && (
    <>
      {enabled === true && (
        <PackagePicker
          plugins={plugins}
          pluginId={packageId}
          versions={versions}
          disabled={running || Boolean(consent)}
          selected={versionId ?? ""}
          onVersion={setVersion}
          onPackage={(id) => {
            setChosenPackage(id);
            setVersion("");
          }}
        />
      )}
      {enabled === false && (
        <p className="text-sm text-muted-foreground">
          Enable Agent Plugins to run ChatGPT checks.
        </p>
      )}
      {plugin && versions.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Choose a package with a ready version.
        </p>
      )}
    </>
  );
  const runAction =
    recordState === "error" ? (
      <Button variant="outline" size="sm" onClick={onRetry}>
        Retry loading checks
      </Button>
    ) : (
      <Button
        size="sm"
        onClick={() => void start()}
        disabled={
          recordState !== "ready" ||
          running ||
          Boolean(consent) ||
          run.status === "unavailable" ||
          (isChatgpt && (enabled !== true || !versionId))
        }
      >
        {running ? (
          <LoaderCircle
            className="motion-safe:animate-spin"
            aria-hidden="true"
          />
        ) : !hasResults && !failure && !cancelled ? (
          <Play aria-hidden="true" />
        ) : null}
        {running
          ? "Running checks…"
          : failure || cancelled
            ? "Retry checks"
            : hasResults
              ? "Run checks again"
              : "Run checks"}
      </Button>
    );
  const runNotice = (
    <ReadinessRunNotice
      directoryName={directoryName}
      running={running}
      failure={failure}
      recordError={recordState === "error"}
      unavailable={run.status === "unavailable"}
      cancelled={cancelled}
      onCancel={
        run.status === "running" ? () => void session.cancelRun() : undefined
      }
    />
  );

  return (
    <>
      {renderHeader(hasResults ? runAction : undefined)}
      {statusStrip}
      {hasResults && (
        <div className="space-y-3 pt-5">
          {packageControls}
          {runNotice}
          {(running || failure || refreshing || cancelled) && (
            <p className="text-xs text-muted-foreground" role="status">
              {refreshing ? "Updating results. " : ""}Previous results
              {checkedAt ? ` from ${dayOf(checkedAt)}` : ""}
            </p>
          )}
        </div>
      )}
      {hasResults && showProgress ? (
        <ReadinessCheckProgress
          blockers={totals.blockers}
          progress={progress}
          unavailable={history?.unavailable}
          status={progressStatus}
          onBack={() => setShowProgress(false)}
        />
      ) : (
        <div className="space-y-5 py-5">
          {hasResults && (
            <section
              className="space-y-3"
              aria-label="Readiness result summary"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  Rules as of{" "}
                  {new Date(flow.version).toLocaleDateString("en-US", {
                    dateStyle: "medium",
                    timeZone: "UTC",
                  })}
                  {checkedAt && ` · Last checked ${dayOf(checkedAt)}`}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowProgress(true)}
                >
                  Progress &amp; status <ArrowRight aria-hidden="true" />
                </Button>
              </div>
              <div className="space-y-1">
                <h2 className="text-xl font-semibold tracking-tight">
                  {directoryName} check results
                </h2>
                <p className="text-sm text-muted-foreground">
                  Follow {directoryName}’s portal order. The directory decides
                  whether to approve your submission.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Badge
                  variant="outline"
                  className={
                    totals.blockers
                      ? "border-destructive/40 bg-destructive/5 text-destructive"
                      : undefined
                  }
                >
                  {totals.blockers
                    ? `${totals.blockers} ${totals.blockers === 1 ? "blocker" : "blockers"}`
                    : "No blockers found"}
                </Badge>
                {[
                  [totals.fields, "fields to fill"],
                  [totals.flags, "likely flags"],
                ].map(([count, label]) => (
                  <Badge
                    key={label}
                    variant="outline"
                    className="border-warning/55 bg-warning/10"
                  >
                    {count} {label}
                  </Badge>
                ))}
                <Badge
                  variant="outline"
                  className="border-dashed text-muted-foreground"
                >
                  {totals.unchecked} not checked
                </Badge>
                <Badge
                  variant="outline"
                  className="border-success/40 bg-success/10"
                >
                  {totals.passed} passed
                </Badge>
              </div>
              {progress && (
                <p className="text-sm text-muted-foreground">
                  {progress.cleared} of {progress.original} original blockers
                  cleared · {progress.added} new{" "}
                  {progress.added === 1 ? "blocker" : "blockers"}
                </p>
              )}
            </section>
          )}
          <ReadinessCheckResults
            key={resultsRunId ?? "empty"}
            flow={flow}
            scope={scope}
            runId={resultsRunId}
            steps={steps}
            beforeResults={
              <ReadinessCheckStart
                directoryName={directoryName}
                server={server.server}
                running={running}
                loading={recordState === "loading"}
                runNotice={runNotice}
                runAction={runAction}
                packageControls={packageControls}
              />
            }
          />
        </div>
      )}
      {consent && (
        <TestPlanConsentDialog
          saved={consent.plan}
          serverName={server.server.name}
          onConfirm={() => void start(consent)}
          onCancel={() => setConsent(undefined)}
        />
      )}
    </>
  );
}
