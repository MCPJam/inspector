import { useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { DirectoryFlow } from "@mcpjam/sdk/browser";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { useDirectorySubmission } from "@/hooks/use-directory-submission";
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
  submissionId,
  recordState,
  ensureSubmission,
  onRetry,
}: {
  projectId: string;
  server: SavedServer;
  flow: DirectoryFlow;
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
      ? (windowRun.errorMessage ?? "Checks did not finish.")
      : undefined);
  const totals = (view?.steps ?? []).reduce(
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
      setError(`Could not start readiness checks. ${sentenceOf(failure)}`);
    } finally {
      starting.current = false;
      setLaunching(false);
    }
  }

  return (
    <>
      <section
        aria-label="Run readiness checks"
        className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
      >
        {isChatgpt && enabled === true && (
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
        {isChatgpt && enabled === false && (
          <p className="text-sm text-muted-foreground">
            Enable Agent Plugins to run ChatGPT checks.
          </p>
        )}
        {plugin && versions.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Choose a package with a ready version.
          </p>
        )}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 text-sm" aria-live="polite">
            <p className="font-medium">
              {running
                ? "Running checks…"
                : refreshing
                  ? "Updating results…"
                  : windowRun?.status === "cancelled"
                    ? "Run cancelled. Run checks again when ready."
                    : resultsRunId
                      ? `Last checked${checkedAt ? ` ${dayOf(checkedAt)}` : ""}`
                      : "No checks run yet"}
            </p>
            <p className="text-xs text-muted-foreground">
              Rules as of{" "}
              {new Date(flow.version).toLocaleDateString("en-US", {
                dateStyle: "medium",
                timeZone: "UTC",
              })}
            </p>
          </div>
          {recordState === "error" ? (
            <Button variant="outline" onClick={onRetry}>
              Retry loading checks
            </Button>
          ) : (
            <Button
              onClick={() => void start()}
              disabled={
                recordState !== "ready" ||
                running ||
                Boolean(consent) ||
                run.status === "unavailable" ||
                (isChatgpt && (enabled !== true || !versionId))
              }
            >
              {running && (
                <LoaderCircle
                  className="motion-safe:animate-spin"
                  aria-hidden="true"
                />
              )}
              {running
                ? "Running checks…"
                : failure || windowRun?.status === "cancelled"
                  ? "Retry checks"
                  : resultsRunId
                    ? "Run checks again"
                    : "Run checks"}
            </Button>
          )}
        </div>
        {!running && failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure} Choose Retry checks to try again.
          </p>
        )}
        {recordState === "error" && (
          <p role="alert" className="text-sm text-destructive">
            Could not load saved checks.
          </p>
        )}
        {run.status === "unavailable" && (
          <p className="text-sm text-muted-foreground">
            Choose a saved remote server to run checks.
          </p>
        )}
        {resultsRunId && (
          <div className="space-y-2 border-t border-border pt-3">
            {(running ||
              failure ||
              refreshing ||
              windowRun?.status === "cancelled") && (
              <p className="text-xs text-muted-foreground">
                Previous results{checkedAt ? ` from ${dayOf(checkedAt)}` : ""}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Badge
                variant="outline"
                className={
                  totals.blockers
                    ? "border-destructive/40 text-destructive"
                    : undefined
                }
              >
                {totals.blockers
                  ? `${totals.blockers} ${totals.blockers === 1 ? "blocker" : "blockers"}`
                  : "No blockers found"}
              </Badge>
              <Badge variant="outline">{totals.fields} fields to fill</Badge>
              <Badge variant="outline">{totals.flags} likely flags</Badge>
              <Badge variant="outline">{totals.unchecked} not checked</Badge>
              <Badge variant="outline">{totals.passed} passed</Badge>
            </div>
            {progress && (
              <p className="text-sm">
                {progress.cleared} of {progress.original} original blockers
                cleared · {progress.added} new{" "}
                {progress.added === 1 ? "blocker" : "blockers"}
              </p>
            )}
            {history?.unavailable && (
              <p className="text-xs text-muted-foreground">
                The original run is unavailable for comparison.
              </p>
            )}
            {totals.unchecked > 0 && (
              <p className="text-xs text-muted-foreground">
                Some checks could not be evaluated. Open each result to see why.
              </p>
            )}
            {totals.blockers === 0 && (
              <p className="text-xs text-muted-foreground">
                The directory decides whether to approve your submission.
              </p>
            )}
          </div>
        )}
      </section>
      <ReadinessCheckResults
        key={resultsRunId ?? "empty"}
        flow={flow}
        scope={scope}
        runId={resultsRunId}
        steps={view?.steps}
      />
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
