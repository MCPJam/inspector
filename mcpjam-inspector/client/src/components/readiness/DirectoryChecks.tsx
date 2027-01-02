import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CircleAlert, CircleCheck, CircleMinus, TriangleAlert, Play } from "lucide-react";
import { placeDirectoryResults, publishingHttpsUrl, type DirectoryFlow } from "@mcpjam/sdk/browser";
import { Application } from "./SubmissionPhases";
import { PhaseNav, type Phase } from "./PhaseNav";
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
  type SubmissionView,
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
import { ConflictNotice } from "./ConflictNotice";
import { NO_PEOPLE } from "./AnswerOrigin";
import { PackagePicker } from "./ReadinessPackagePicker";
import type { SavedServer } from "./ReadinessPage";
import { sentenceOf } from "./error-sentence";
import { isConfirmed, recordConfirmed } from "./test-plan-consent";
import { TestPlanConsentDialog } from "./TestPlanConsentDialog";
import { useResultHistory } from "./use-readiness-check-records";

function stepsForCheckedPackage(flow: DirectoryFlow, view: SubmissionView) {
  if (flow.directory !== "openai") return view.steps;
  const entries = view.steps.flatMap(({ findings }) => findings);
  if (!entries.some(({ staleBecause }) => staleBecause?.includes("pluginVersionId"))) {
    return view.steps;
  }

  // Check displays the completed run's package. Keep other changes to its evidence.
  const placed = new Map(entries.map((entry) => [entry.finding.id, entry]));
  return placeDirectoryResults({
    flow,
    answers: view.answers,
    findings: entries.map(({ finding }) => finding),
    findingFreshness(finding) {
      const entry = placed.get(finding.id);
      return {
        staleBecause: entry?.staleBecause?.filter((key) => key !== "pluginVersionId") ?? [],
        expiredWithoutInputs: entry?.evidenceStatus === "not-tested",
      };
    },
  });
}

export function DirectoryChecks({
  projectId,
  server,
  flow,
  directoryName,
  selection,
  onSubmissions,
  submissionId,
  recordState,
  ensureSubmission,
  onRetry,
}: {
  projectId: string;
  server: SavedServer;
  flow: DirectoryFlow;
  directoryName: string;
  selection: ReactNode;
  onSubmissions: () => void;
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
  const [phase, setPhase] = useState<Phase>("Check server");
  const checking = phase === "Check server";
  const config = server.server.config;
  async function go(next: Phase) {
    if (!(await session.saveNow())) return;
    if (next === "Check server") {
      setChosenPackage(undefined);
      setVersion("");
    }
    setShowProgress(false);
    setPhase(next);
  }
  const [includePackage, setIncludePackage] = useState(false);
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
  const [showSetup, setShowSetup] = useState(true);
  const starting = useRef(false);
  const { view, run } = session;
  const scope = submissionId ? { projectId, submissionId } : undefined;
  const enabled = usePluginsEnabledState();
  const isChatgpt = flow.directory === "openai";
  const canLoadPackages = isChatgpt && enabled === true;
  const plugins = useProjectPlugins(canLoadPackages ? projectId : null);
  const selectedPackage = chosenPackage ?? view?.pluginId;
  const packageId = plugins?.some((item) => item.pluginId === selectedPackage)
    ? selectedPackage
    : undefined;
  const plugin = useProjectPlugin(packageId);
  const versions =
    plugin?.versions.filter((entry) => entry.status === "ready") ?? [];
  const selectedVersion =
    version || (!chosenPackage ? view?.pluginVersionId : undefined);
  const readyVersion = versions.find(
    (entry) => entry.pluginVersionId === selectedVersion,
  );
  const versionId = readyVersion?.pluginVersionId;
  const resultsRunId = view?.resultsRunId ?? undefined;
  const history = useResultHistory(
    projectId, server.id, flow.directory, submissionId, resultsRunId,
    canLoadPackages ? plugins : [],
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
    run.error ??
    (recordState === "error"
      ? "Could not load saved checks. Select Retry loading checks to try again."
      : undefined) ??
    (windowRun?.status === "failed"
      ? (windowRun.errorMessage ?? "Readiness checks did not finish. Select Retry checks to run them again.")
      : undefined);
  const url = config && "url" in config ? config.url?.toString() : undefined;
  const useSavedUrl = !isChatgpt && !session.values["connection.serverUrl"] && Boolean(url && publishingHttpsUrl(url));
  const answered = new Set(view?.answers.map(({ key }) => key));
  const resultSteps = view ? stepsForCheckedPackage(flow, view) : undefined;
  const steps = resultSteps?.map((step) => {
    const fieldIssues = knownDirectoryFieldIssues(flow, step.fieldIssues, answered).filter(
      issue => !useSavedUrl || issue.key !== "connection.serverUrl",
    );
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
      steps?.flatMap(({ findings }) => findings) ?? [],
    );

  async function start(confirmed?: NonNullable<typeof consent>) {
    if (starting.current) return;
    starting.current = true;
    setError(undefined);
    setLaunching(true);
    setPendingRun(undefined);
    setConsent(undefined);
    try {
      if (!(await session.saveNow())) {
        return;
      }
      const target = confirmed?.scope ?? {
        projectId,
        submissionId: await ensureSubmission(),
      };
      const plan = confirmed?.plan ?? (await getTestPlan(target));
      const selectedPackage = confirmed
        ? confirmed.selectedPackage
        : includePackage && packageId && versionId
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
        ...(isChatgpt && !selectedPackage ? [true] : []),
      );
      setPendingRun({ id: receipt.runId, previousId: windowRun?.id });
      session.watchRun(receipt.runId);
      setShowProgress(false);
      setShowSetup(false);
    } catch (failure) {
      setError(`Could not start readiness checks. ${sentenceOf(failure)} Select Retry checks to start a new run.`);
    } finally {
      starting.current = false;
      setLaunching(false);
    }
  }

  const hasResults = Boolean(resultsRunId);
  const packageName = hasResults ? history?.gradedPackage?.name : includePackage && plugin?.displayName;
  const packageVersion = hasResults ? history?.gradedPackage?.version : includePackage && readyVersion?.declaredVersion;
  const changeSetup = async () => {
    if (!(await session.saveNow())) return;
    setPhase("Check server");
    setShowProgress(false);
    setShowSetup(true);
  };
  const cancelled = windowRun?.status === "cancelled";
  const packageControls = isChatgpt && (
    <>
      {enabled === true && (
        <Button size="sm" variant="outline" aria-pressed={includePackage}
          disabled={running || Boolean(consent)}
          onClick={() => setIncludePackage(!includePackage)}>
          {includePackage ? "Check server only" : "Include a saved ZIP"}
        </Button>
      )}
      {enabled === true && includePackage && (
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
      {!includePackage && (
        <p className="text-sm text-muted-foreground">
          Only the server will be checked.
        </p>
      )}
      {includePackage && plugin && versions.length === 0 && (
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
        size={showSetup ? "default" : "sm"}
        onClick={() => void start()}
        disabled={
          recordState !== "ready" ||
          running ||
          (refreshing && !session.error) ||
          Boolean(consent) ||
          run.status === "unavailable" ||
          (includePackage && (enabled !== true || !versionId))
        }
      >
        {showSetup && !running && <Play aria-hidden />}
        {running
          ? "Running checks…"
          : refreshing && !session.error
            ? "Loading results…"
            : failure || cancelled
              ? "Retry checks"
              : hasResults && !showSetup
                ? "Run checks again"
                : "Run checks"}
      </Button>
    );
  const runNotice = (
    <ReadinessRunNotice
      directoryName={directoryName}
      running={running}
      failure={failure}
      unavailable={run.status === "unavailable"}
      cancelled={cancelled}
      onCancel={
        run.status === "running" ? () => void session.cancelRun() : undefined
      }
    />
  );

  return (
    <>
      {showSetup ? (
        <ReadinessCheckStart
          selection={<fieldset disabled={launching}>{selection}</fieldset>}
        >
          {includePackage && packageControls}
          {runNotice}
          {session.error && (
            <p role="alert" className="text-sm text-destructive">
              {session.error}
            </p>
          )}
          {recordState === "loading" && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading saved checks…
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {runAction}
            {!includePackage && isChatgpt && enabled && (
              <Button variant="ghost" disabled={running || Boolean(consent)} onClick={()=>setIncludePackage(true)}>
                Include a saved ZIP
              </Button>
            )}
            {(hasResults || (running && !launching)) && (
              <Button
                variant="outline"
                onClick={() => {
                  setChosenPackage(undefined);
                  setVersion("");
                  setShowSetup(false);
                }}
              >
                {running ? "View current run" : "View last results"}
              </Button>
            )}
          </div>
        </ReadinessCheckStart>
      ) : (
        <div className="mx-auto max-w-[77rem] px-5 py-6 sm:px-10 sm:py-8">
          <div className="mb-4 flex items-center justify-between">
            <Button variant="ghost" size="sm" className="-ml-2" onClick={() => void changeSetup()}>
              <ArrowLeft aria-hidden /> Back to check setup
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={session.pluginSaving}
              onClick={async () => {
                if (await session.saveNow()) onSubmissions();
              }}
            >
              All submissions
            </Button>
          </div>
          <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <span className="grid size-6 place-items-center rounded-md border bg-muted">
                  <img className="size-4" src={isChatgpt ? "/openai_logo.png" : "/claude_logo.png"} alt="" />
                </span>
                {directoryName} <span className="text-muted-foreground">/</span> {server.server.name}
                {checking && history?.serverOnly && " · Server only"}
                {checking && packageName && ` · ${packageName}`}
                {checking && packageVersion && ` · ${packageVersion}`}
              </p>
              <h1 className="text-3xl font-bold tracking-[-0.045em] sm:text-[2.625rem] sm:leading-tight">
                {checking ? (hasResults ? "Check results" : "Check server") : phase === "Prepare" ? "Prepare application" : phase}
              </h1>
            </div>
            {checking && (!running || hasResults) && (
              <div className="flex flex-wrap items-center gap-2">
                {isChatgpt && hasResults && (
                  <span className="text-sm text-muted-foreground">
                    {includePackage
                      ? readyVersion
                        ? "Next check includes " + readyVersion.declaredVersion
                        : "Choose a version in check setup"
                      : "Next check covers the server only"}
                  </span>
                )}
                {runAction}
              </div>
            )}
          </header>
          <PhaseNav phase={phase} go={go} disabled={!view || session.pluginSaving || running} />
          <div className="space-y-3 pt-4 empty:hidden">
            {runNotice}
            {!hasResults && refreshing && !session.error && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading check results…
              </p>
            )}
            {view?.steps.some(step => step.findings.some(result => result.staleBecause?.includes("pluginVersionId"))) && (
              <p role="status" className="text-sm text-muted-foreground">
                These results cover an older ZIP. Select the replacement ZIP in check setup and run checks again.
              </p>
            )}
            {session.error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-sm text-destructive"
              >
                {session.error}
                {hasResults && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void session.saveNow()}
                  >
                    Retry saving
                  </Button>
                )}
              </div>
            )}
            {session.conflict && (
              <ConflictNotice flow={flow} session={session} people={NO_PEOPLE} />
            )}
            {hasResults && (running || failure || refreshing || cancelled) && (
              <p className="text-sm text-muted-foreground" role="status">
                {refreshing ? "Updating results. " : ""}Showing results
                {checkedAt
                  ? ` from ${dayOf(checkedAt)}`
                  : " from the previous run"}
                .
              </p>
            )}
          </div>
          {!hasResults && (running || refreshing) && (
            <div aria-hidden className="space-y-4 py-5 motion-safe:animate-pulse">
              <div className="h-20 rounded-lg bg-muted" />
              {[1, 2, 3].map((row) => (
                <div key={row} className="h-32 rounded-lg border p-4">
                  <div className="mb-4 h-4 w-1/3 rounded bg-muted" />
                  <div className="h-3 w-2/3 rounded bg-muted" />
                </div>
              ))}
            </div>
          )}
          {!checking && scope && view && (
            <Application
              phase={phase}
              flow={flow}
              scope={scope}
              session={session}
              go={go}
              name={server.server.name}
              url={url}
              useSavedUrl={useSavedUrl}
              pluginsEnabled={canLoadPackages}
            />
          )}
          {checking && !hasResults && isChatgpt && !running && (
            <div className="pt-3">{packageControls}</div>
          )}
          {checking && resultsRunId &&
            (showProgress ? (
              <ReadinessCheckProgress
                blockers={totals.blockers}
                progress={progress}
                comparisonPending={!history}
                unavailable={history?.unavailable}
                onBack={() => setShowProgress(false)}
              />
            ) : (
              <div className="space-y-5 py-5">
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
                      Check progress
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 items-center gap-4 rounded-xl border p-5 text-sm font-medium tabular-nums @[48rem]:grid-cols-[2fr_1fr_1fr_1fr] [&>span]:flex [&>span]:items-center [&>span]:gap-2">
                    <span className="text-base font-semibold">
                      <CircleAlert aria-hidden className={totals.blockers ? "text-destructive" : "text-muted-foreground"} />
                      {totals.blockers + totals.fields} to fix
                      {totals.blockers > 0 &&
                        ` (${totals.blockers} ${totals.blockers === 1 ? "blocker" : "blockers"})`}
                    </span>
                    <span><TriangleAlert aria-hidden className="size-5 text-warning" />{totals.flags} to review</span>
                    <span><CircleMinus aria-hidden className="size-5 text-muted-foreground" />{totals.unchecked} not checked</span>
                    <span><CircleCheck aria-hidden className="size-5 text-success" />{totals.passed} passed</span>
                  </div>
                </section>
                <ReadinessCheckResults
                  flow={flow}
                  scope={scope}
                  runId={resultsRunId}
                  steps={steps}
                  session={session}
                  savedPluginId={history?.gradedPackage?.id}
                />
              </div>
            ))}
          {checking && hasResults && !running && (
            <footer className="flex flex-wrap justify-end gap-2 border-t pt-4">
              <Button
                variant="outline"
                onClick={() => void go("Submit & track")}
              >
                Go to Submit &amp; track
              </Button>
              <Button onClick={() => void go("Prepare")}>Continue to Prepare</Button>
            </footer>
          )}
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
