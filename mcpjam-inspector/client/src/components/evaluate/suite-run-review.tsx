import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useEvalRecordedCasesEnabled } from "@/hooks/use-decision-recording";
import { convexErrMessage } from "@/lib/convex-error";
import {
  EvalServerConnectionError,
  launchReasonOf,
  runsOnMcpjamInstead,
  suiteOnMcpjamUrl,
} from "@/lib/eval-launch-reason";
import {
  aiLaunchRefusalOf,
  type AiLaunchProblem,
} from "@/lib/ai-launch-problems";
import { AiLaunchProblemsList } from "@/components/shared/ai-launch-problems-list";
import { Loader2, Play, Settings2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { FieldError } from "@mcpjam/design-system/field-error";
import { ErrorCard } from "@/components/ui/error-card";
import { isHostedMode } from "@/lib/apis/mode-client";
import { RunIterationControl } from "./run-iteration-control";
import { canReplayToolCalls } from "./tool-call-replay";
import { rememberIterations, suiteRunIterations } from "./suite-run-iterations";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@mcpjam/design-system/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@mcpjam/design-system/tooltip";
import { compactModelIdTail, disambiguateLabels, trimOrUndefined } from "@/lib/environment-label";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { ConfiguredSuiteRunReview } from "./suite-run-matrix";
import { hasBlockingPreflight, scopePreflightToEnvironments, scopePreflightToHosts, type RunPreflightState } from "./suite-run-preflight";
import { OrgProviderSetupNotice, RunPreflightNotices } from "./run-preflight-notices";
import { PreflightNotice } from "./preflight-notice";
import { SurfaceLimitNotice } from "@/components/billing/SurfaceLimitNotice";
import { buildProactiveCreditsRefusal, extractEvaluateLaunchLimitRefusal } from "@/lib/limit-refusal-adapter";
import type { LimitRefusal } from "@/shared/limit-refusal";
import { RunReviewServers } from "./run-review-servers";
import {
  RunReviewServerConfiguration,
  type ServerConfigurationTarget,
} from "./run-review-server-configuration";
import { ORG_PROVIDER_SETUP_REQUIRED } from "./suite-run-preflight-org-keys";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { UncertainWritesCheck } from "./uncertain-writes-notice";
import type { CaseRunLaunchOptions, EvalCase, EvalSuite } from "../evals/types";
import {
  savedCaseTargets,
  startCaseReview,
} from "./case-workspace/case-launch-preview";
import type { CaseLaunchTarget } from "./case-workspace/pending-case-launches";
import { reasoningEffortLabel } from "@/components/effort/effort-control";
import { RunsAsLine } from "./suite-runs-as";
import {
  MockSignInPreflightNotice,
  scopeAccountPreflight,
} from "./suite-run-account-preflight";
import { SharedServerAccountRows } from "../evals/shared-account-pickers";
import type { SharedEvalAccountSelection } from "@/lib/evals/eval-accounts";
import {
  onlyModelFreeCases,
  supportsLiveSkillCases,
} from "@/lib/evals/case-run-steps";

type ReviewEnvironment = Pick<
  ProjectEnvironmentView,
  | "environmentId"
  | "hostId"
  | "modelId"
  | "modelSelection"
  | "name"
  | "serverAttachmentId"
  | "skillSelection"
  | "secretSelection"
  | "computerEnvironmentId"
> & Partial<Pick<ProjectEnvironmentView, "revision">>;
export type SuiteRunReviewProps = {
  projectId?: string | null;
  suite: EvalSuite;
  cases: readonly EvalCase[];
  /** A provided title, including an empty one, identifies a case-scoped sheet. */
  caseTitle?: string;
  initialIterations?: number;
  environments?: readonly ReviewEnvironment[];
  hostNamesById: ReadonlyMap<string, string | null>;
  onClose: (options?: { preserveDraft: boolean }) => void;
  onStart: (
    suite: EvalSuite,
    options: CaseRunLaunchOptions & { iterationOverride: number },
  ) => unknown;
  /**
   * Persists the case draft as it stood when Start was clicked, before any
   * launch preparation; `false` refuses the launch. Preparing a matrix run
   * takes several round trips, so saving afterwards would overwrite an edit
   * made in between.
   */
  saveBeforeRun?: () => Promise<boolean>;
  onEditSettings?: () => void;
  configLocked?: boolean;
  disabledReason?: string | null;
  preflight?: RunPreflightState;
  /** Tools whose write a cancelled run left unknown; Start waits for a check. */
  uncertainWrites?: readonly string[];
};

export function suiteReviewTargets(
  suite: EvalSuite,
  environments: readonly ReviewEnvironment[],
  names: ReadonlyMap<string, string | null>,
) {
  if (suite.environmentIds?.length)
    return suite.environmentIds.map((id) => {
      const environment = environments.find(
        (item) => item.environmentId === id,
      );
      return {
        id,
        client: environment
          ? (names.get(environment.hostId) ??
            `Client …${environment.hostId.slice(-6)}`)
          : `Environment …${id.slice(-6)}`,
        model: environment?.modelId
          ? `${compactModelIdTail(environment.modelId)}${
              environment.modelSelection?.settings?.reasoningEffort
                ? ` · ${reasoningEffortLabel(environment.modelSelection.settings.reasoningEffort)}`
                : ""
            }`
          : "Client default",
        detail: trimOrUndefined(environment?.name),
      };
    });
  if (suite.hostAttachments?.length)
    return suite.hostAttachments.map((host) => ({
      id: host.namedHostId,
      client:
        names.get(host.namedHostId) ??
        host.hostName ??
        `Client …${host.namedHostId.slice(-6)}`,
      model: "Case models",
      detail: undefined,
    }));
  return [
    {
      // Defensive fallback for older suites; the backend self-heals on launch.
      id: "suite-default",
      client: "Suite configuration",
      model: "Case models",
      detail: undefined,
    },
  ];
}

export function selectReviewTargets(
  suite: EvalSuite,
  selected: readonly string[],
): EvalSuite {
  if (selected.length === 0)
    throw new Error("Select at least one client and model.");
  const filtered = suite.environmentIds?.length
    ? {
        ...suite,
        environmentIds: suite.environmentIds.filter((id) =>
          selected.includes(id),
        ),
      }
    : suite.hostAttachments?.length
      ? {
          ...suite,
          hostAttachments: suite.hostAttachments.filter((host) =>
            selected.includes(host.namedHostId),
          ),
        }
      : suite;
  if (
    (suite.environmentIds?.length && !filtered.environmentIds?.length) ||
    (suite.hostAttachments?.length &&
      !suite.environmentIds?.length &&
      !filtered.hostAttachments?.length)
  )
    throw new Error(
      "The selected targets are no longer attached to this suite.",
    );
  return filtered;
}

export function SuiteRunReview(props: SuiteRunReviewProps) {
  const projectId = props.projectId ?? props.suite.projectId;
  return projectId ? (
    <ConfiguredSuiteRunReview {...props} projectId={projectId} />
  ) : (
    <SuiteRunReviewContent {...props} />
  );
}

export function SuiteRunReviewContent({
  liveSkillsEnabled,
  projectId,
  suite,
  cases,
  caseTitle,
  initialIterations,
  environments = [],
  hostNamesById,
  onClose,
  onStart,
  saveBeforeRun,
  onEditSettings: editSettings,
  configLocked = isCiOwnedSuite(suite),
  disabledReason: blockedReason,
  preflight,
  uncertainWrites,
  matrix,
}: SuiteRunReviewProps & {
  liveSkillsEnabled?: boolean;
  matrix?: {
    needsModelChoice?: boolean;
    targets?: CaseLaunchTarget[];
    count: number;
    fieldBlocked?: boolean;
    render: (disabled: boolean) => ReactNode;
    /** Changes whenever the matrix selection does. */
    signature?: string;
  };
}) {
  const isCaseRun = caseTitle !== undefined;
  const onEditSettings = configLocked ? undefined : editSettings;
  const modelFree = !matrix && onlyModelFreeCases(cases);
  const reviewTargets = suiteReviewTargets(suite, environments, hostNamesById);
  const labeledTargets = reviewTargets.map((target) => ({
    ...target,
    label: [target.client, modelFree ? undefined : target.model, target.detail]
      .filter(Boolean)
      .join(" · "),
  }));
  const targets = modelFree ? disambiguateLabels(labeledTargets) : labeledTargets;
  const [writesChecked, setWritesChecked] = useState(false);
  const [selected, setSelected] = useState(() =>
    targets.map((target) => target.id),
  );
  // Case overrides keep their count; suite setup starts at its own minimum.
  const [iterations, setIterations] = useState(() =>
    String(
      suiteRunIterations(suite, {
        preferred: initialIterations,
        floor: isCaseRun ? 1 : undefined,
      }),
    ),
  );
  const [startingAction, setStartingAction] = useState<"run" | "replay" | null>(
    null,
  );
  const starting = startingAction !== null;
  const replayEnabled = useEvalRecordedCasesEnabled();
  const replayableCount = replayEnabled
    ? cases.filter(canReplayToolCalls).length
    : 0;
  const nonReplayableCount = cases.length - replayableCount;
  const oneNonReplayableCase = nonReplayableCount === 1;
  const replayWarningId = useId();
  const [serverConfiguration, setServerConfiguration] =
    useState<ServerConfigurationTarget | null>(null);
  const [runAccounts, setRunAccounts] = useState<SharedEvalAccountSelection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [limitRefusal, setLimitRefusal] = useState<LimitRefusal | null>(null);
  const [connectionError, setConnectionError] =
    useState<EvalServerConnectionError | null>(null);
  const [mockSignIn, setMockSignIn] = useState<Omit<
    Parameters<typeof MockSignInPreflightNotice>[0],
    "disabled" | "realServerId"
  > | null>(null);
  const showFailure = (message: string, failure: unknown) => {
    const refusal = launchReasonOf(failure).mockSignIn;
    const limit = refusal ? null : extractEvaluateLaunchLimitRefusal(failure, message);
    setMockSignIn(refusal ? { refusal, message } : null);
    setLimitRefusal(limit);
    setError(refusal || limit ? null : message);
  };
  // The backend's launch refusal under the org's AI key policy lists every
  // dependency that can't run on the organization's providers.
  const [launchProblems, setLaunchProblems] = useState<AiLaunchProblem[]>([]);
  const [cloudOnly, setCloudOnly] = useState(false);
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    setError(null);
    setLimitRefusal(null);
    setConnectionError(null);
    setMockSignIn(null);
    setLaunchProblems([]);
    setCloudOnly(false);
  }, [iterations, selected, runAccounts, matrix?.signature]);
  const lock = useRef(false);
  const lastActionRef = useRef<"run" | "replay">("run");
  const count = Number(iterations);
  const validCount = Number.isInteger(count) && count >= 1 && count <= 10;
  const activeTargets = targets.filter((target) =>
    selected.includes(target.id),
  );
  const selectionCount = matrix?.count ?? activeTargets.length;
  // Without the matrix, the clients or environments are picked here, so only
  // theirs count.
  const selectedIds = activeTargets.map((target) => target.id);
  const scopedPreflight =
    !preflight || matrix
      ? preflight
      : scopeAccountPreflight(
          suite.environmentIds?.length
            ? scopePreflightToEnvironments(preflight, selectedIds)
            : suite.hostAttachments?.length
              ? scopePreflightToHosts(preflight, suite, selectedIds)
              : preflight,
          suite,
          selectedIds,
        );
  const sharedServers = scopedPreflight?.sharedServers;
  const [liveServer, setLiveServer] = useState<string>();
  const serverNames = scopedPreflight?.serverNames;
  const serverName = serverNames?.length === 1 ? serverNames[0] : undefined;
  const serverId = serverName && !isCaseRun &&
    !configLocked && selectionCount === 1 && isHostedMode() &&
    supportsLiveSkillCases(cases)
    ? scopedPreflight?.serverConnection?.(serverName)?.serverId
    : undefined;
  const live = liveSkillsEnabled && serverId && serverId === liveServer;
  const sharedServerName = scopedPreflight?.sharedServerName;
  const unavailableRunAccounts = runAccounts.filter((account) =>
    !sharedServers?.some((server) => server.serverId === account.serverId),
  );
  const disabledReason =
    blockedReason ?? scopedPreflight?.outOfCreditsReason;
  const activeLimitRefusal =
    limitRefusal ??
    (!blockedReason && scopedPreflight?.outOfCreditsReason
      ? buildProactiveCreditsRefusal()
      : null);
  const launchBlocked =
    Boolean(disabledReason) ||
    matrix?.needsModelChoice === true ||
    Boolean(matrix?.fieldBlocked) ||
    unavailableRunAccounts.length > 0 ||
    hasBlockingPreflight(scopedPreflight);
  const variantsPerTarget =
    modelFree || matrix || suite.environmentIds?.length
      ? cases.length
      : cases.reduce((sum, item) => sum + Math.max(1, item.models.length), 0);
  const total = validCount ? variantsPerTarget * count * selectionCount : null;
  const cooldownBlocked = Boolean(
    limitRefusal?.recovery.primaryAction === "retry_after_wait" &&
      (limitRefusal.facts?.retryAfterMs ?? 0) > 0,
  );
  const startDisabled =
    starting ||
    connecting ||
    !validCount ||
    !selectionCount ||
    !cases.length ||
    launchBlocked ||
    (Boolean(uncertainWrites?.length) && !writesChecked);
  const start = async (action: "run" | "replay") => {
    if (
      lock.current ||
      startDisabled ||
      (action === "replay" && !replayableCount)
    )
      return;
    lock.current = true;
    lastActionRef.current = action;
    const modeOption: Pick<CaseRunLaunchOptions, "mode"> =
      action === "replay" ? { mode: "frozen" } : {};
    setError(null);
    setConnectionError(null);
    setMockSignIn(null);
    if (isCaseRun) {
      try {
        const selectedSuite = matrix
          ? suite
          : selectReviewTargets(suite, selectedIds);
        await startCaseReview(
          {
            projectId,
            suite: selectedSuite,
            cases,
            onClose,
            onStart,
            saveBeforeRun,
          },
          matrix?.targets ??
            savedCaseTargets({
              suite: selectedSuite,
              cases,
              environments,
              hostNamesById,
            }),
          count,
          runAccounts,
          modeOption,
        );
      } catch (failure) {
        if (failure instanceof EvalServerConnectionError) {
          setConnectionError(failure);
        } else {
          showFailure(
            convexErrMessage(failure, "Could not prepare this run. Try again."),
            failure,
          );
        }
      } finally {
        lock.current = false;
      }
      return;
    }
    setStartingAction(action);
    setLaunchProblems([]);
    setCloudOnly(false);
    try {
      await onStart(
        matrix
          ? suite
          : selectReviewTargets(
              suite,
              activeTargets.map((target) => target.id),
            ),
        // Failures come back here to show inline, not as a toast behind it.
        {
          iterationOverride: count,
          throwOnFailure: true,
          ...(action === "run" && live && serverId ? {
            manualSkills: { serverId, excludedUris: [] },
            idempotencyKey: crypto.randomUUID(),
          } : {}),
          ...(runAccounts.length ? { runAccounts } : {}),
          ...modeOption,
        },
      );
      if (!isCaseRun) rememberIterations(suite._id, count);
      onClose();
    } catch (failure) {
      if (failure instanceof EvalServerConnectionError) {
        setConnectionError(failure);
        return;
      }
      // A refusal under the organization's AI key policy shows the backend's
      // full list of problems under one headline. Anything else: a ConvexError
      // keeps its reason in `data`; its message is the raw
      // "[CONVEX M(…)] Server Error".
      const refusal = aiLaunchRefusalOf(failure);
      setLaunchProblems(refusal?.problems ?? []);
      // A suite only MCPJam's runners can run: link to it there.
      setCloudOnly(runsOnMcpjamInstead(failure));
      showFailure(
        refusal?.message ??
          convexErrMessage(failure, "Could not start this run. Try again."),
        failure,
      );
    } finally {
      lock.current = false;
      setStartingAction(null);
    }
  };

  const replayButton = (
    <Button
      className="w-full"
      variant="outline"
      disabled={startDisabled || cooldownBlocked || Boolean(limitRefusal)}
      onClick={() => void start("replay")}
      {...(nonReplayableCount ? { "aria-describedby": replayWarningId } : {})}
    >
      {startingAction === "replay" && <Loader2 className="size-4 animate-spin" />}
      {startingAction === "replay" ? "Starting replay…" : "Replay tool calls"}
    </Button>
  );

  const visibleServerNames = new Set(scopedPreflight?.serverNames);
  const connectionFailureIsInline = Boolean(
    connectionError?.serverRefs.length &&
    connectionError.serverRefs.every((ref) =>
      visibleServerNames.has(scopedPreflight?.serverName(ref) ?? ""),
    ),
  );
  const footerError = error ?? (!connectionFailureIsInline ? connectionError?.message : null);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        // A Configure modal can dismiss on the same event as the sheet.
        if (!open && !starting && !serverConfiguration) onClose();
      }}
    >
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-xl"
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (starting) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (starting) event.preventDefault();
        }}
      >
        <SheetHeader className="border-b border-border px-6 py-4 pr-12">
          <SheetTitle className="break-words text-lg tracking-tight">
            {isCaseRun ? "Set up run" : `Set up run · ${suite.name}`}
          </SheetTitle>
          {isCaseRun && (
            <p className="text-sm text-muted-foreground">
              {caseTitle || "Untitled test case"}
            </p>
          )}
          {scopedPreflight?.serverNames?.length || onEditSettings ? (
            <RunReviewServers
              preflight={scopedPreflight}
              launchFailure={connectionFailureIsInline ? connectionError : null}
              disabled={starting}
              onConnectingChange={setConnecting}
              onConfigure={setServerConfiguration}
              onRetry={(name) => {
                if (!connectionError || !scopedPreflight) return;
                const remaining = connectionError.serverRefs.filter(
                  (ref) => scopedPreflight.serverName(ref) !== name,
                );
                setConnectionError(
                  remaining.length
                    ? new EvalServerConnectionError(
                        connectionError.message,
                        remaining,
                        connectionError.detail,
                      )
                    : null,
                );
              }}
              suiteSettingsAction={onEditSettings && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={starting}
                  onClick={() => {
                    onClose({ preserveDraft: true });
                    onEditSettings();
                  }}
                >
                  <Settings2 className="size-4" aria-hidden />
                  Suite settings
                </Button>
              )}
            />
          ) : null}
        </SheetHeader>
        <div className="flex-1 space-y-5 p-6">
          {scopedPreflight?.orgConfigProblems?.includes(ORG_PROVIDER_SETUP_REQUIRED) && (
            <OrgProviderSetupNotice preflight={scopedPreflight} disabled={starting} />
          )}
          {matrix ? (
            matrix.render(starting)
          ) : (
            <section>
              <h3 className="text-sm font-semibold">
                {modelFree ? "Run setups" : "Clients and models"}{" "}
                <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">
                  {activeTargets.length}/{targets.length}
                </span>
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {modelFree
                  ? "These render checks run without a target model."
                  : isCaseRun
                    ? "Each client/model combination runs this test case."
                    : "Each client/model combination runs the whole suite."}
              </p>
              <div className="mt-3 overflow-hidden rounded-lg border border-border">
                {targets.map((target) => (
                  <label
                    key={target.id}
                    className="flex cursor-pointer items-center gap-3 border-b border-border/60 p-4 last:border-0 hover:bg-muted/30"
                  >
                    <Checkbox
                      checked={selected.includes(target.id)}
                      disabled={starting}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked
                            ? [...current, target.id]
                            : current.filter((id) => id !== target.id),
                        )
                      }
                      aria-label={target.label}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">
                        {modelFree ? target.label : target.client}
                      </span>
                      {!modelFree && target.detail && (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {target.detail}
                        </span>
                      )}
                    </span>
                    {!modelFree && (
                      <span className="max-w-[50%] break-words text-right font-mono text-xs text-muted-foreground">
                        {target.model}
                      </span>
                    )}
                  </label>
                ))}
              </div>
              {!selectionCount && (
                <FieldError className="mt-2">
                  {modelFree
                    ? "Select at least one run setup."
                    : "Select at least one client and model."}
                </FieldError>
              )}
            </section>
          )}
          <RunsAsLine
            entries={scopedPreflight?.runsAs?.filter(
              (entry) =>
                !sharedServers?.some((server) => server.serverId === entry.serverId),
            )}
          />
          {sharedServers?.length && sharedServerName ? (
            <section data-testid="run-accounts-shared">
              <h3 className="mb-3 text-sm font-semibold">
                {sharedServers.length > 1 ? "Accounts" : "Account"}
              </h3>
              <SharedServerAccountRows
                servers={sharedServers}
                serverName={sharedServerName}
                selections={runAccounts}
                onChange={setRunAccounts}
                disabled={starting}
                suiteDefaults={suite.accounts}
                cases={cases}
              />
            </section>
          ) : null}
          {unavailableRunAccounts.length ? (
            <ErrorCard
              title="Selected accounts unavailable"
              error="Some selected accounts are outside the current setup."
              density="row"
              action={{
                label: "Clear those choices",
                onClick: () =>
                  setRunAccounts((accounts) =>
                    accounts.filter(
                      (account) => !unavailableRunAccounts.includes(account),
                    ),
                  ),
              }}
            />
          ) : null}
          {scopedPreflight && (
            <RunPreflightNotices
              preflight={scopedPreflight}
              disabled={starting}
              configLocked={configLocked}
              onEditSettings={
                onEditSettings
                  ? () => {
                      onClose({ preserveDraft: true });
                      onEditSettings();
                    }
                  : undefined
              }
            />
          )}
          {mockSignIn ? (
            <MockSignInPreflightNotice
              {...mockSignIn}
              realServerId={scopedPreflight?.realServerOf?.(
                mockSignIn.refusal.mockId,
              )}
              disabled={starting}
            />
          ) : null}
          <RunIterationControl
            value={iterations}
            onChange={setIterations}
            disabled={starting}
          />
          {liveSkillsEnabled && serverId && (
            <label className="flex items-center gap-3 text-sm">
              <Checkbox
                checked={live === true}
                disabled={starting}
                onCheckedChange={(checked) => setLiveServer(checked ? serverId : undefined)}
              />
              Use live skills from {serverName} for this run (Preview)
            </label>
          )}
        </div>
        <div className="space-y-4 border-t border-border bg-muted/20 p-6">
          <div className="flex items-baseline justify-between gap-4">
            <div>
              <p className="text-sm text-muted-foreground">
                <strong className="font-semibold tabular-nums text-foreground">
                  {cases.length}
                </strong>{" "}
                {cases.length === 1 ? "case" : "cases"} ×{" "}
                <strong className="font-semibold tabular-nums text-foreground">
                  {validCount ? count : "—"}
                </strong>{" "}
                repetitions ×{" "}
                <strong className="font-semibold tabular-nums text-foreground">
                  {selectionCount}
                </strong>{" "}
                {modelFree ? "run setups" : "client:model combos"}
              </p>
              {variantsPerTarget !== cases.length && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Includes {variantsPerTarget} case/model combinations per
                  client.
                </p>
              )}
            </div>
            <p className="shrink-0 font-mono text-xl font-semibold">
              {total?.toLocaleString() ?? "—"}
              <span className="ml-1 font-sans text-xs font-normal text-muted-foreground">
                iterations
              </span>
            </p>
          </div>
          {uncertainWrites?.length ? (
            <UncertainWritesCheck
              tools={uncertainWrites}
              checked={writesChecked}
              disabled={starting}
              onCheckedChange={setWritesChecked}
            />
          ) : null}
          {activeLimitRefusal ? (
            <SurfaceLimitNotice
              refusal={activeLimitRefusal}
              activity="evaluate"
              onRetry={() => { setLimitRefusal(null); void start(lastActionRef.current); }}
            />
          ) : footerError ? (
            <PreflightNotice tone="error">
              <div role="alert">
                <p className="whitespace-pre-line">{footerError}</p>
                <AiLaunchProblemsList problems={launchProblems} />
                {cloudOnly && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-xs" asChild>
                    <a href={suiteOnMcpjamUrl(suite._id)} target="_blank" rel="noreferrer">
                      Open on MCPJam
                    </a>
                  </Button>
                )}
              </div>
            </PreflightNotice>
          ) : !starting && disabledReason && (
            <FieldError>{disabledReason}</FieldError>
          )}
          {scopedPreflight?.orgModelsLoading && (
            <p role="status" className="text-sm text-muted-foreground">
              Checking organization models…
            </p>
          )}
          {!starting && !disabledReason && !scopedPreflight?.orgModelsLoading &&
            matrix?.needsModelChoice &&
            !scopedPreflight?.orgConfigProblems?.includes(ORG_PROVIDER_SETUP_REQUIRED) && (
              <p role="status" className="text-sm text-foreground">
                Choose an organization model for the flagged clients.
              </p>
            )}
          <Button
            className="w-full"
            disabled={startDisabled || cooldownBlocked || Boolean(activeLimitRefusal)}
            onClick={() => void start("run")}
          >
            {startingAction === "run" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Play className="size-4" />
            )}
            {startingAction === "run"
              ? "Starting run…"
              : isCaseRun
                ? "Run test case"
                : "Start run"}
          </Button>
          {replayableCount > 0 &&
            (nonReplayableCount > 0 ? (
              <div className="space-y-2">
                {replayButton}
                <p id={replayWarningId} className="text-xs text-foreground/80">
                  {nonReplayableCount} of {cases.length} cases{" "}
                  {oneNonReplayableCase ? "requires" : "require"} a prompt, so a
                  tool call only run will fail{" "}
                  {oneNonReplayableCase ? "this case" : "these cases"}.
                </p>
              </div>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>{replayButton}</TooltipTrigger>
                <TooltipContent variant="muted" sideOffset={6}>
                  Run the same calls without the model.
                </TooltipContent>
              </Tooltip>
            ))}
        </div>
      </SheetContent>
      {serverConfiguration && (
        <RunReviewServerConfiguration
          {...serverConfiguration}
          onClose={() => setServerConfiguration(null)}
        />
      )}
    </Sheet>
  );
}
