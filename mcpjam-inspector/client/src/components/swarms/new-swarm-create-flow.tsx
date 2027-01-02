/**
 * Full-page New swarm create flow: Describe → Confirm details → Run swarm.
 *
 * Describe collects who the users are and which clients/servers they hit.
 * Reused personas keep their own journeys; intensity sizes generation only
 * and stays on its default until Confirm. Primary action is always Continue.
 *
 * Nothing is written until Create & launch. After launch, Run swarm shows the
 * live persona × client matrix; leaving keeps runs going on Overview.
 */
import { aiLaunchRefusalSentence } from "@/lib/ai-launch-problems";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@workos-inc/authkit-react";
import { useConvex, useConvexAuth } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { ChevronLeft, Loader2 } from "lucide-react";
import { NewSwarmDescribeStep } from "./new-swarm-describe-step";
import { ProgressStepper } from "@/components/shared/progress-stepper";
import { SWARM_DESCRIPTION_MAX_CHARS } from "@/shared/swarm-description";
import {
  appendToDraft,
  readDescribeAttachment,
} from "@/components/swarms/describe-attachment";
import { SwarmTargetComposer } from "@/components/swarms/swarm-target-composer";
import {
  backendErrorMessage,
  resolveSwarmJourneyPayload,
  SwarmTargetMaterializeError,
  type CreateProjectEnvironmentFn,
} from "@/components/swarms/swarm-target-materialize";
import {
  buildEnvJourneyPayload,
  MAX_ENVIRONMENTS_PER_JOURNEY,
} from "@/components/swarms/journey-environments";
import {
  defaultComposerState,
  emptyComposerState,
  isComposeMode,
  type EnvironmentComposerState,
} from "@/components/environment-composer/environment-stack";
import {
  ComposerResolveError,
  isAdhocUnavailable,
} from "@/components/environment-composer/resolve-stacks";
import { useComposerResolver } from "@/components/environment-composer/use-composer-resolver";
import { useCloudServerReadiness } from "@/components/environment-composer/use-cloud-server-readiness";
import { MAX_PERSONAS_PER_PROJECT } from "@/components/swarms/GenerateSwarmDialog";
import { mintPersonaAvatarLook } from "@/components/swarms/persona-pixel-avatar";
import {
  NewSwarmConfirmStep,
  type ConfirmLaunchPayload,
  type LaunchTarget,
  type ProposedPersona,
  type ReusedPersona,
} from "@/components/swarms/new-swarm-confirm-step";
import type { SwarmMcpTrafficDraft } from "./swarm-mcp-traffic-settings";
import { useSwarmClock } from "./use-swarm-clock";
import {
  NewSwarmRunningStep,
  type SwarmLaunchedRun,
} from "@/components/swarms/new-swarm-running-step";
import {
  buildEnvironmentSelectionKey,
  clearNewSwarmFlowDraft,
  readLastSwarmDescribeSetup,
  readNewSwarmFlowDraft,
  restoreLastSwarmTarget,
  saveLastSwarmDescribeSetup,
  saveNewSwarmFlowDraft,
} from "@/components/swarms/new-swarm-flow-draft";
import {
  DEFAULT_SWARM_INTENSITY,
  DEFAULT_SWARM_ITERATIONS,
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
  SWARM_INTENSITY_PRESETS,
} from "@/components/swarms/swarm-intensity";
import {
  LaunchJourneyRunError,
  SwarmGenerateError,
  generateSwarmPersonaBatch,
  launchSwarmRun,
  type LaunchRecordView,
  type SwarmLaunchReply,
} from "@/lib/swarm-api";
import {
  alsoFailedNotice,
  withChosenIterations,
} from "@/components/swarms/swarm-funding-plan";
import {
  failedGoalError,
  fundingRefusalNotice,
  launchProblemsText,
  newSwarmLaunchKey,
  newSwarmLaunchRequest,
  startsAfresh,
} from "@/components/swarms/new-swarm-launch";
import {
  MAX_RUBRIC_CRITERIA,
  mergeRubrics,
  serializeRubricForWire,
} from "@/shared/journey-rubric";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { useSandboxImagesEnabled } from "@/hooks/useSandboxImagesEnabled";
import { useProjectEnvironmentsEnabledState } from "@/hooks/useProjectEnvironmentsEnabled";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useSkillsEnabled } from "@/hooks/useSkillsEnabled";
import { useHostList } from "@/hooks/useClients";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { pickableHosts } from "@/lib/web-accounts/clients";
import { harnessTargetOfHost } from "@/lib/harness-model-locks";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { usePreviewedHostId } from "@/hooks/use-previewed-client-id";
import { usePreviewedEnvironmentId } from "@/hooks/use-previewed-environment-id";
import { useProjectServerAttachments } from "@/hooks/useViews";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import { track } from "@/lib/analytics";
import { toast } from "@/lib/toast";
import { describeCloudServerBlock } from "@/lib/cloud-server-readiness";
import {
  environmentLabel,
  environmentLabelsById,
} from "@/lib/environment-label";
import { type EnvironmentMoveRow } from "@/components/swarms/reused-environment-move";
import { ErrorCard } from "@/components/ui/error-card";
import {
  launchedRunsOf,
  restoredLaunchRows,
  swarmLaunchNotice,
  swarmLaunchRows,
  useSwarmRunLaunch,
  withLaunchProgress,
  type SwarmLaunchRow,
} from "./swarm-launch-progress";
import { GuestSignInMessage } from "@/components/auth/GuestSignInMessage";
import { WebApiError } from "@/lib/apis/web/base";
import { signInRemedyMessage } from "@/lib/sign-in-required";
import { useDbUserBootstrapStatus } from "@/contexts/db-user-ready-context";
import { cn } from "@/lib/utils";
import { buildHostsPath, useAppNavigate } from "@/lib/app-navigation";
import { reusedGoalJudgeConfig } from "@/components/swarms/reused-goal-judge";
import {
  preflightSwarmTargets,
  resolveSwarmEnvironment,
  missingSwarmModelMessage,
  SwarmTargetPreflightError,
} from "./swarm-target-preflight";

/**
 * The authoring rail. Findings is a state of a finished swarm, not a fourth
 * circle that can never be current.
 */
const CREATE_STEPS = [
  { id: "describe", label: "Describe" },
  { id: "confirm", label: "Confirm details" },
  { id: "running", label: "Run swarm" },
] as const;

/**
 * The prefilled Swarm name.
 *
 * The frame asks for a suggestion, and a date is the only honest one at first
 * paint: the name field sits ABOVE the description, so there is no user input
 * to derive a title from yet. Deriving it later would fight the user — the
 * field is editable and most people will rewrite it — so it is computed once
 * on mount and then left alone.
 */
export function suggestSwarmName(now: Date): string {
  const day = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(now);
  return `Swarm · ${day}`;
}

/** Backend cap on `swarms.name`. */
const SWARM_NAME_MAX = 120;

/** Below this, an elapsed counter is noise rather than reassurance. */
const ELAPSED_VISIBLE_AFTER_SECONDS = 3;
/** Past this, the wait is worth explaining rather than just counting. */
const SLOW_GENERATION_SECONDS = 30;

/**
 * What the Describe step says while it waits.
 *
 * A spinner alone is what made a slow generation read as a hang: the reporter's
 * "buffered for a while" was a working request with nothing to show for itself.
 * So the line names the STAGE (targets are resolved before the model is called,
 * and that stage can itself create environments), counts real elapsed seconds
 * rather than faking a progress bar, and after a while says the thing the user
 * actually needs to decide with — that leaving costs nothing, because the flow
 * writes no rows until Launch.
 *
 * No ETA is quoted: generation is one model call whose latency scales with the
 * environment's tool inventory, and a number we'd have to invent would be worse
 * than none.
 */
export function generationProgressLine(args: {
  stage: "targets" | "personas";
  elapsedSeconds: number;
  personaCount: number;
  journeyCount: number;
}): string {
  const { stage, elapsedSeconds, personaCount, journeyCount } = args;
  const what =
    stage === "targets"
      ? "Preparing targets: resolving the environments to generate against"
      : `Writing ${personaCount} ${
          personaCount === 1 ? "persona" : "personas"
        } with up to ${journeyCount} ${
          journeyCount === 1 ? "goal" : "goals"
        } each, grounded on the target's tools`;
  const elapsed =
    elapsedSeconds >= ELAPSED_VISIBLE_AFTER_SECONDS
      ? ` · ${elapsedSeconds}s elapsed`
      : "";
  const patience =
    elapsedSeconds >= SLOW_GENERATION_SECONDS
      ? " Still generating. Nothing is saved until you launch."
      : "";
  return `${what}${elapsed}.${patience}`;
}

export type CreateSwarmDraft = {
  name: string;
  description?: string;
  environmentIds?: string[];
  config: {
    sessionsPerTarget: number;
    maxTurns: number;
    setupWrites?: boolean;
  };
  judgeConfig?: GoalJudgeConfig;
  rubric?: ReturnType<typeof serializeRubricForWire>;
  idempotencyKey: string;
};

export type CreatePersonaDraft = {
  name: string;
  role: string;
  notes?: string;
  avatarShape: number;
  avatarPalette: number;
  idempotencyKey: string;
};

export type CreateJourneyDraft = {
  name?: string;
  goal: string;
  hostIds: string[];
  environmentIds: string[];
  config: {
    sessionsPerTarget: number;
    maxTurns: number;
    setupWrites?: boolean;
  };
  judgeConfig?: GoalJudgeConfig;
  rubric?: ReturnType<typeof serializeRubricForWire>;
  /** Authoring provenance — the swarm this journey is created in. */
  swarmRefId?: string;
  idempotencyKey: string;
};

type FlowPersona = ReusedPersona;

function errorMessageOf(err: unknown, fallback: string): string {
  // The org's AI key policy refused it: name every dependency that can't run
  // on the organization's providers, not only the first. A refusal with no
  // list (generation, until it runs on organization keys) reads as the
  // shared copy for its code.
  const refused = aiLaunchRefusalSentence(err);
  if (refused) return refused;
  return backendErrorMessage(err) ?? fallback;
}

interface NewSwarmCreateFlowProps {
  projectId: string;
  organizationId?: string;
  environments: ProjectEnvironmentView[] | undefined;
  /** Host id → display name for auto-naming materialized envs. */
  hostNameById: (hostId: string) => string;
  createEnvironment: CreateProjectEnvironmentFn;
  /** Existing project personas, for the reuse row. */
  personas: FlowPersona[] | undefined;
  /** Write the authoring container. Idempotent — a retry replays the row. */
  onCreateSwarm: (draft: CreateSwarmDraft) => Promise<string>;
  onCreatePersona: (draft: CreatePersonaDraft) => Promise<string>;
  onCreateJourney: (
    personaRefId: string,
    draft: CreateJourneyDraft,
  ) => Promise<string>;
  /** Apply this swarm's promises to a REUSED journey before launch: the
   * Describe env selection (when its stored fan-out differs) and the merged
   * swarm rubric / authored judge. Every field is optional — only what
   * actually changed is sent. `journeys:updateJourney` under the hood. */
  onUpdateJourney: (
    journeyRefId: string,
    patch: {
      environmentIds?: string[];
      hostIds?: string[];
      rubric?: ReturnType<typeof serializeRubricForWire>;
      judgeConfig?: GoalJudgeConfig;
      /** Confirm edits a reused goal's text in place (BB-122). */
      goal?: string;
    },
  ) => Promise<void>;
  onCancel: () => void;
  /** Hands back a label per launched run so the swarm page can name the
   * groups after the persona and journey instead of a run id. The swarm run
   * id is this launch's durable home — Findings is the default tab. */
  onDone: (
    runLabels: Map<string, string>,
    swarmRunGroupId?: string | null,
  ) => void;
  /**
   * Follow a live finding to its evidence. `swarmRunGroupId` is this launch's
   * swarm run id, so the caller can send the user to the swarm's OWN page (the run's
   * durable home) rather than the flat Sessions list — the wizard's Running
   * step has no URL of its own, so that page is what makes leaving reversible.
   * `null` only when nothing has launched yet.
   */
  onOpenSession: (target: {
    sessionId: string;
    swarmRunGroupId: string | null;
    runLabels: Map<string, string>;
  }) => void;
  /** Leave create flow and open Personas for an existing persona. */
  /**
   * Persist an edit to an EXISTING persona from Confirm (BB-122).
   *
   * Unlike everything else in this flow, this writes before launch — the row
   * is already in the database and shared with every other swarm that reuses
   * it. That is why Confirm gates it behind an explicit Save rather than
   * mirroring keystrokes. `personas:updatePersona` under the hood.
   */
  onSaveExistingPersona: (
    personaRefId: string,
    patch: { name?: string; role?: string; notes?: string },
  ) => Promise<void>;
  /**
   * Save the project's clustering settings. Optional: absent hides the row, so
   * a surface on an older backend renders the flow unchanged rather than
   * offering a control whose mutation would be rejected.
   */
}

export function NewSwarmCreateFlow(props: NewSwarmCreateFlowProps) {
  const { user } = useAuth();
  // Initialize the whole wizard from one identity's stored snapshot.
  return (
    <NewSwarmCreateFlowSession key={user?.id} {...props} userId={user?.id} />
  );
}

function NewSwarmCreateFlowSession({
  organizationId,
  projectId,
  environments,
  hostNameById,
  createEnvironment,
  personas,
  onCreateSwarm,
  onCreatePersona,
  onCreateJourney,
  onUpdateJourney,
  onCancel,
  onDone,
  onOpenSession,
  onSaveExistingPersona,
  userId,
}: NewSwarmCreateFlowProps & { userId: string | undefined }) {
  const skillsEnabled = useSkillsEnabled();
  // Materialized targets carry an image pin only under its own flag.
  const sandboxImagesEnabled = useSandboxImagesEnabled();
  const environmentsFlag = useProjectEnvironmentsEnabledState();
  const environmentsEnabled = environmentsFlag === true;
  // Ad-hoc AND archived, because this is the lookup Confirm uses to say where a
  // reused goal is set up to run, and both kinds are exactly what a journey
  // ends up pointing at. It never feeds a list anyone picks from.
  const allEnvironments = useProjectEnvironments(projectId, {
    includeArchived: true,
    includeAdhoc: true,
  });
  const convex = useConvex();
  const navigate = useAppNavigate();
  const [preflightModelFailure, setPreflightModelFailure] =
    useState<SwarmTargetPreflightError | null>(null);
  const resolveComposerTargets = useComposerResolver(projectId, {
    requireServerAttachment: true,
    allowEmptyServerSelection: false,
  });
  const { isAuthenticated } = useConvexAuth();
  const isUserReady = useDbUserReady();
  const { isEnsuringUser } = useDbUserBootstrapStatus();
  /** MCPJam-model generation requires a WorkOS session + a settled users row. */
  const authReadyForGeneration = !!userId && isUserReady;
  const hostsQueryEnabled = isAuthenticated && shouldQueryProjectId(projectId);
  const attachmentsQueryEnabled =
    isAuthenticated && isUserReady && shouldQueryProjectId(projectId);
  const { hosts: listedHosts, isLoading: hostsLoading } = useHostList({
    isAuthenticated,
    projectId,
  });
  const webClientsEnabled = useWebClientsEnabled();
  const { serverAttachments, isLoading: attachmentsLoading } =
    useProjectServerAttachments({ isAuthenticated, projectId });
  const [previewedHostId] = usePreviewedHostId(projectId);
  const [previewedEnvironmentId] = usePreviewedEnvironmentId(projectId);
  /**
   * The draft this mount is resuming, read ONCE so every initializer below sees
   * the same snapshot. Null on a genuine cold start.
   *
   * This flow is remounted for reasons the user did not ask for — the Swarms
   * route re-enters its "still deciding who you are" spinner whenever a Convex
   * websocket reconnect (returning to a backgrounded tab does one) makes the
   * membership query re-resolve — and a remount used to throw away a whole
   * generated slate. See `new-swarm-flow-draft.ts`.
   */
  const [restoredDraft] = useState(() =>
    userId ? readNewSwarmFlowDraft(projectId, userId) : null,
  );
  const [lastSetup, setLastSetup] = useState(() =>
    readLastSwarmDescribeSetup(projectId, userId),
  );
  const savedHostIds = lastSetup?.targetState.stack.hostIds;
  const hosts = useMemo(
    () => pickableHosts(listedHosts, webClientsEnabled, savedHostIds),
    [listedHosts, webClientsEnabled, savedHostIds],
  );
  const [step, setStep] = useState<"describe" | "confirm" | "running">(
    restoredDraft?.step ?? "describe",
  );
  const [draft, setDraft] = useState(
    restoredDraft?.description ?? lastSetup?.description ?? "",
  );
  // A file whose read a remount cut short. Kept, and re-persisted, until a
  // file is attached successfully: its text is still missing from the draft
  // however many remounts later. It does not hold Continue — only a live read
  // can finish, and this one never will.
  const [interruptedFile, setInterruptedFile] = useState<string | null>(
    restoredDraft?.attachingFile ?? null,
  );
  const [attachError, setAttachError] = useState<string | null>(
    interruptedFile
      ? `Reading ${interruptedFile} was interrupted when this view reloaded. Attach it again.`
      : null,
  );
  // The file being read, one at a time. Continue waits on it: a read that
  // settled after generation started would append text the personas were
  // never generated from. Persisted so a remount mid-read can say so.
  const [attachingFile, setAttachingFile] = useState<string | null>(null);
  const attachFile = useCallback(async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setAttachingFile(file.name);
    try {
      const result = await readDescribeAttachment(file);
      if (!result.ok) {
        setAttachError(result.error);
        return;
      }
      setAttachError(null);
      setInterruptedFile(null);
      setDraft((current) => appendToDraft(current, result.text));
    } finally {
      setAttachingFile(null);
    }
  }, []);
  /**
   * Required, and prefilled — see {@link suggestSwarmName}. Computed once via
   * the lazy initializer so it does not change under the user on re-render.
   */
  // Read-only: this flow prefills the name and no longer offers a field to
  // edit it, so there is no setter to keep. `nameEdited` below is fixed the
  // same way.
  const [swarmName] = useState(
    // `||`, not `??`: a draft written before this field existed carries an
    // empty string, which should still fall back to the suggestion.
    () => restoredDraft?.name || suggestSwarmName(new Date()),
  );
  /**
   * Whether the user has typed in the name field.
   *
   * `hasResumableWork` needs to tell an edited name from the untouched
   * suggestion — a bare non-empty check would mark every fresh form resumable
   * and leave a draft behind for a flow nobody started. Comparing against the
   * initial value cannot do it across a remount: the restored name IS the
   * initial value there, so an edited name read as untouched and its own draft
   * was cleared. So the fact is recorded, and travels with the draft.
   */
  const [nameEdited] = useState(restoredDraft?.nameEdited === true);
  const [targetState, setTargetState] = useState<EnvironmentComposerState>(
    () => restoredDraft?.targetState ?? emptyComposerState(),
  );
  const targetSeed = useRef<"pending" | "fallback" | "ready">(
    restoredDraft?.targetInitialized ? "ready" : "pending",
  );
  const handleTargetChange = (next: EnvironmentComposerState) => {
    targetSeed.current = "ready";
    setTargetState(next);
  };
  /** Env ids after materialize (compose path). Cleared when the composer changes. */
  const [resolvedEnvironmentIds, setResolvedEnvironmentIds] = useState<
    string[] | null
  >(restoredDraft?.resolvedEnvironmentIds ?? null);
  const [resolvedEnvironments, setResolvedEnvironments] = useState<
    ProjectEnvironmentView[] | null
  >(restoredDraft?.resolvedEnvironments ?? null);
  /** Newly created envs may lag the live list query — keep them for payload/labels. */
  const [createdEnvOverlay, setCreatedEnvOverlay] = useState<
    ProjectEnvironmentView[]
  >(restoredDraft?.createdEnvOverlay ?? []);
  const [materializing, setMaterializing] = useState(false);
  /** "Add existing personas" popover. */
  // Sizes GENERATION only — how many personas and goals the Describe step
  // asks for. Confirm no longer picks it: iterations is the control there.
  const pushIntensity = restoredDraft?.pushIntensity ?? DEFAULT_SWARM_INTENSITY;
  // One entry per persona, keyed by its proposal key. Absent means the
  // default: a persona the user has not touched costs nothing to store,
  // and a regenerated slate mints new keys rather than inheriting numbers
  // from personas that no longer exist.
  const [iterationsByPersona, setIterationsByPersona] = useState<
    Record<string, number>
  >(restoredDraft?.iterationsByPersona ?? {});
  const [mcpTraffic, setMcpTraffic] = useState<SwarmMcpTrafficDraft | null>(
    restoredDraft?.mcpTraffic ?? null,
  );
  // The judge picked on Confirm. Not part of the resumable draft: a reload
  // falls back to the managed default, which is what an untouched row means.
  const [judgeConfig, setJudgeConfig] = useState<GoalJudgeConfig | undefined>(
    undefined,
  );
  const handleIterationsChange = useCallback(
    (personaKey: string, value: number) => {
      // Clearing the field reports "", which Number() turns into 0; the clamp
      // below lifts that to the minimum rather than quoting zero conversations.
      // The guard covers anything that cannot be clamped at all.
      if (!Number.isFinite(value)) return;
      const next = Math.min(
        MAX_SWARM_ITERATIONS,
        Math.max(MIN_SWARM_ITERATIONS, Math.round(value)),
      );
      setIterationsByPersona((current) => ({
        ...current,
        [personaKey]: next,
      }));
      // The notice quotes the split as it stood when a launch stopped. A counter
      // changes that split, and a notice left behind would then contradict the
      // numbers it sits under.
      setFundingNotice(null);
    },
    [],
  );
  const [reusedIds, setReusedIds] = useState<string[]>(
    restoredDraft?.reusedIds ?? lastSetup?.reusedIds ?? [],
  );
  const [proposed, setProposed] = useState<ProposedPersona[]>(
    restoredDraft?.proposed ?? [],
  );
  // The runs a restored draft shows until its swarm run's launch loads. A new
  // launch clears them.
  const [draftRuns, setDraftRuns] = useState<SwarmLaunchedRun[]>(
    restoredDraft?.launchedRuns ?? [],
  );
  const [generating, setGenerating] = useState(false);
  /** When the in-flight generation started — drives the progress line. */
  const [generatingSince, setGeneratingSince] = useState<number | null>(null);
  const generationNow = useSwarmClock(generatingSince === null ? 0 : Infinity);
  const generationElapsedSeconds =
    generatingSince === null
      ? 0
      : Math.max(0, Math.floor((generationNow - generatingSince) / 1000));
  const [launching, setLaunching] = useState(false);
  // One row per planned goal from Start swarm on. Once the server replies,
  // each row reads its goal from the launch (`withLaunchProgress` below).
  const [plannedRows, setPlannedRows] = useState<SwarmLaunchRow[]>(() =>
    restoredDraft?.launch.swarmRunId && restoredDraft.launch.targets
      ? restoredLaunchRows(
          restoredDraft.launch.targets,
          restoredDraft.launchedRuns,
        )
      : [],
  );
  // A generation that was in flight when this flow was remounted cannot be
  // resumed: the request belonged to the unmounted component. Saying so beats
  // restoring a Describe step that looks like the user never pressed Continue.
  const [describeStepError, setDescribeStepError] = useState<unknown | null>(
    restoredDraft?.generatingSince != null
      ? "Persona generation was interrupted when this view reloaded. Nothing was saved. Select Continue to generate again."
      : null,
  );
  // Interrupted before the server replied: the launch may have begun, and
  // Start swarm replays it by its key rather than starting it twice.
  const [errorMessage, setErrorMessage] = useState<string | null>(
    restoredDraft?.launching && !restoredDraft.launch.swarmRunId
      ? "Swarm startup was interrupted. Press Start swarm to retry."
      : null,
  );
  /**
   * The backend refused generation because the visitor is anonymous. Held
   * separately from `errorMessage` because the remedy is a control, not a
   * sentence: `ErrorCard` would render "Sign in to generate personas and
   * journeys." with nothing to press.
   */
  const [generateSignInRequired, setGenerateSignInRequired] = useState<
    string | null
  >(null);
  // Sync latch: `generating`/`launching` are state, so two fast clicks in one
  // tick would both see the old value and fire twice.
  const inFlightRef = useRef(false);
  // Rows a previous attempt already created. A launch failure leaves the user
  // on Confirm with a Retry, and without this the retry would create every
  // persona and journey a SECOND time — the rows are already real, only the
  // launch needs redoing.
  const persistedTargetsRef = useRef<LaunchTarget[] | null>(
    restoredDraft?.launch.targets ?? null,
  );
  // Why a persona or goal of the first attempt was not created. A launch that
  // follows a stop for review runs only what was created, and without this it
  // would end in a plain success: the failure was said once, on the stop, and
  // cleared with the next click. Cleared wherever the persisted rows are.
  const creationIssueRef = useRef<string | null>(null);
  // Environments baked into those persisted journeys. If the user goes Back
  // and changes the env selection, retrying must NOT relaunch the old
  // single-client journeys while the matrix shows the new multi-client set.
  const persistedEnvironmentKeyRef = useRef<string | null>(
    restoredDraft?.launch.environmentKey ?? null,
  );
  // The same rows as state, so Confirm can preview the sponsored split of the
  // WHOLE launch once its goals exist. Mirrors the ref at each place it moves.
  const [createdTargets, setCreatedTargets] = useState<LaunchTarget[] | null>(
    restoredDraft?.launch.targets ?? null,
  );
  // Sponsored-split review: bumped to re-read the preview after a launch
  // stopped on it, and the sentence explaining why it stopped.
  const [fundingRefreshKey, setFundingRefreshKey] = useState(0);
  const [fundingNotice, setFundingNotice] = useState<string | null>(null);
  /**
   * The server launch this flow started: its swarm run, its record as the
   * reply had it, and why a persona or goal was left out of it. The swarm
   * run's own read takes over once it loads, so the rows follow the server
   * after the reply and after a reload (the draft keeps the swarm run id).
   */
  const [serverLaunch, setServerLaunch] = useState<{
    swarmRunId: string;
    reply: LaunchRecordView | null;
    creationIssue: string | null;
  } | null>(() =>
    restoredDraft?.launch.swarmRunId
      ? {
          swarmRunId: restoredDraft.launch.swarmRunId,
          reply: null,
          creationIssue: null,
        }
      : null,
  );
  /**
   * Part of the launch's idempotency key, bumped when a refused launch cannot
   * be replayed (`startsAfresh`) so the next one is planned again.
   */
  const launchAttemptRef = useRef(restoredDraft?.launch.launchAttempt ?? 0);
  /**
   * Stable prefix for this authoring session's idempotency keys.
   *
   * Every row the launch creates derives its key from this plus its own stable
   * local key, so a retry re-sends the SAME keys and the backend replays the
   * rows it already wrote instead of creating a second persona and journey per
   * proposal. Kept in the session draft alongside `persistedTargetsRef` so a
   * remount or reload between attempts resumes the same keys instead of
   * doubling every row.
   */
  const flowIdRef = useRef<string | null>(restoredDraft?.launch.flowId ?? null);
  /** The swarm row this launch created, so a retry doesn't create a second. */
  const persistedSwarmIdRef = useRef<string | null>(
    restoredDraft?.launch.swarmId ?? null,
  );

  // Where the server's launch stands: live from the swarm run once it loads,
  // the reply until then.
  const liveLaunch = useSwarmRunLaunch(
    projectId,
    serverLaunch?.swarmRunId ?? null,
  );
  const launchRecord = liveLaunch ?? serverLaunch?.reply ?? null;
  const launchRows = useMemo(
    () => withLaunchProgress(plannedRows, createdTargets, launchRecord),
    [createdTargets, launchRecord, plannedRows],
  );
  const launchedRuns = useMemo(
    () =>
      launchRecord ? launchedRunsOf(createdTargets, launchRecord) : draftRuns,
    [createdTargets, draftRuns, launchRecord],
  );
  // Stays on the Running screen until dismissed: a launch that ended without
  // starting every goal says why beside the runs that did start.
  const launchNotice = useMemo(
    () =>
      swarmLaunchNotice({
        launch: launchRecord,
        targets: createdTargets,
        creationIssue: serverLaunch?.creationIssue ?? null,
      }),
    [createdTargets, launchRecord, serverLaunch],
  );
  // Labels for Overview session grouping, handed to onDone when the user
  // leaves Running.
  const runLabels = useMemo(
    () => new Map(launchedRuns.map((run) => [run.runId, run.label])),
    [launchedRuns],
  );

  const envList = useMemo(() => environments ?? [], [environments]);

  useEffect(() => {
    if (targetSeed.current === "ready") return;
    const savedTarget = lastSetup?.targetState;
    const hasSavedTarget =
      savedTarget &&
      (savedTarget.customized || savedTarget.environmentIds.length > 0);
    // A new default depends on the flag. A saved stack can be used immediately.
    if (environmentsFlag === undefined && !hasSavedTarget) return;
    if (targetSeed.current === "fallback" && !environmentsEnabled) return;
    // Wait until the queries that feed the seed have settled — but only when
    // those queries are actually enabled. A skipped host/attachment query
    // reports loading forever (`undefined`), which used to block seeding for
    // unauthenticated or transient-project opens.
    if (environmentsEnabled && environments === undefined) return;
    if (hostsQueryEnabled && hostsLoading) return;
    if (attachmentsQueryEnabled && attachmentsLoading) return;
    // Auth settled but DB user not ready yet — attachments are still skipped.
    // Seeding now would permanently miss the default server group.
    if (isAuthenticated && shouldQueryProjectId(projectId) && !isUserReady) {
      return;
    }
    // Any non-empty stack or customized flag means the user already touched
    // the composer; do not overwrite a slot-only edit that landed before seed.
    if (
      targetSeed.current === "pending" &&
      (targetState.customized ||
        targetState.environmentIds.length > 0 ||
        targetState.stack.hostIds.length > 0 ||
        targetState.stack.serverAttachmentId != null ||
        targetState.stack.skillSelection != null ||
        targetState.stack.computerEnvironmentId != null)
    ) {
      targetSeed.current = "ready";
      return;
    }
    const effectiveEnvList = environmentsEnabled ? envList : [];
    const offerableAttachments = serverAttachments.filter(
      (group) => group.serverIds.length > 0,
    );
    const preferMcpjamHarness =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("harness") === "mcpjam";
    const mcpjamHosts = preferMcpjamHarness
      ? hosts.filter((host) => !harnessTargetOfHost(host))
      : hosts;
    const mcpjamHostSet = new Set(mcpjamHosts.map((host) => host.hostId));
    const baseNext = hasSavedTarget
      ? restoreLastSwarmTarget(
          savedTarget,
          effectiveEnvList,
          hosts,
          offerableAttachments,
        )
      : defaultComposerState({
          environments: preferMcpjamHarness ? [] : effectiveEnvList,
          hosts: mcpjamHosts.length > 0 ? mcpjamHosts : hosts,
          preferredHostId: preferMcpjamHarness ? undefined : previewedHostId,
          preferredEnvironmentId: preferMcpjamHarness
            ? undefined
            : previewedEnvironmentId,
          serverAttachments: offerableAttachments,
          environmentsEnabled: preferMcpjamHarness
            ? false
            : environmentsEnabled,
        });
    const next =
      baseNext && preferMcpjamHarness && hasSavedTarget
        ? (() => {
            const keptMcpjamHostIds = baseNext.stack.hostIds.filter((id) =>
              mcpjamHostSet.has(id),
            );
            const fallbackHostId = mcpjamHosts[0]?.hostId;
            return {
              ...baseNext,
              environmentIds: [],
              customized: true,
              stack: {
                ...baseNext.stack,
                serverAttachmentId:
                  baseNext.stack.serverAttachmentId ??
                  offerableAttachments[0]?._id ??
                  null,
                hostIds:
                  keptMcpjamHostIds.length > 0
                    ? keptMcpjamHostIds
                    : fallbackHostId
                      ? [fallbackHostId]
                      : baseNext.stack.hostIds,
              },
            };
          })()
        : baseNext;
    // Latch only once something was actually seeded. Latching first meant a
    // mount where hosts and environments were both momentarily empty — `next`
    // is null then — latched forever and never re-seeded when the queries
    // landed, leaving the composer blank for the rest of the flow.
    // `use-swarm-default-target.ts` has always done it in this order.
    if (!next) return;
    // Keep the editable stack usable while named Environments are unavailable.
    // If the flag arrives later, replace the automatic fallback exactly once.
    targetSeed.current =
      !environmentsEnabled && lastSetup?.targetState.environmentIds.length
        ? "fallback"
        : "ready";
    setTargetState(next);
  }, [
    attachmentsLoading,
    attachmentsQueryEnabled,
    envList,
    environments,
    environmentsEnabled,
    environmentsFlag,
    hosts,
    hostsLoading,
    hostsQueryEnabled,
    isAuthenticated,
    isUserReady,
    lastSetup,
    previewedEnvironmentId,
    previewedHostId,
    projectId,
    serverAttachments,
    targetState.customized,
    targetState.environmentIds.length,
    targetState.stack.computerEnvironmentId,
    targetState.stack.hostIds.length,
    targetState.stack.serverAttachmentId,
    targetState.stack.skillSelection,
  ]);

  const composeMode = isComposeMode(targetState);
  const environmentIds = useMemo(() => {
    if (resolvedEnvironmentIds) return resolvedEnvironmentIds;
    if (!composeMode) return targetState.environmentIds;
    return [];
  }, [composeMode, resolvedEnvironmentIds, targetState.environmentIds]);
  const envListForPayload = useMemo(() => {
    const byId = new Map(envList.map((e) => [e.environmentId, e]));
    for (const env of createdEnvOverlay) {
      byId.set(env.environmentId, env);
    }
    for (const env of resolvedEnvironments ?? []) {
      byId.set(env.environmentId, env);
    }
    return [...byId.values()];
  }, [createdEnvOverlay, envList, resolvedEnvironments]);

  /**
   * Identity of "where this swarm runs", used to invalidate the retry caches
   * below. It must cover EVERY field that changes what a target resolves to —
   * a field left out means editing it silently reuses journeys, a swarm row and
   * goals built for the old setup.
   *
   * Skill pins are in the key for exactly that reason. They are order-bearing at
   * resolve time (the resolver iterates them into `composeSkillChannels`), so
   * unlike the ids above they are NOT sorted.
   */
  const environmentSelectionKey = useMemo(
    () =>
      buildEnvironmentSelectionKey({
        composeMode,
        environmentIds: targetState.environmentIds,
        hostIds: targetState.stack.hostIds,
        serverAttachmentId: targetState.stack.serverAttachmentId,
        computerEnvironmentId: targetState.stack.computerEnvironmentId,
        skillSelection: targetState.stack.skillSelection,
        customized: targetState.customized,
      }),
    [composeMode, targetState],
  );

  // A restored draft already carries the resolution for the selection key it
  // was saved with, so the mount pass of this reset would throw away work the
  // draft exists to keep.
  const skipResolvedResetRef = useRef(restoredDraft !== null);
  useEffect(() => {
    if (skipResolvedResetRef.current) {
      skipResolvedResetRef.current = false;
      return;
    }
    setResolvedEnvironmentIds(null);
    setResolvedEnvironments(null);
  }, [environmentSelectionKey]);

  useEffect(() => {
    // Drop the retry cache whenever the env selection diverges from what those
    // journeys were created with — including the case where an older attempt
    // cached targets without recording an env key (null ≠ "a|b").
    if (persistedTargetsRef.current == null) return;
    if (persistedEnvironmentKeyRef.current === environmentSelectionKey) return;
    persistedTargetsRef.current = null;
    creationIssueRef.current = null;
    setCreatedTargets(null);
    setFundingNotice(null);
    persistedEnvironmentKeyRef.current = null;
    // Those rows are no longer the ones we'd relaunch, so the swarm they were
    // going to join is void too — the next attempt is a genuinely new swarm.
    persistedSwarmIdRef.current = null;
    flowIdRef.current = null;
  }, [environmentSelectionKey]);
  const personaList = useMemo(() => personas ?? [], [personas]);
  const preset = SWARM_INTENSITY_PRESETS[pushIntensity];
  const reusedPersonas = useMemo(
    () => personaList.filter((persona) => reusedIds.includes(persona._id)),
    [personaList, reusedIds],
  );

  const hasGenerateTargets =
    (!composeMode && targetState.environmentIds.length > 0) ||
    (composeMode && targetState.stack.hostIds.length > 0);

  // Explicit groups need servers the selected execution venue can reach.
  const serverReadiness = useCloudServerReadiness({
    projectId,
    state: targetState,
    environments: envList,
    requireServerSelection: true,
  });
  const serverBlock = describeCloudServerBlock(serverReadiness);
  // An explicit override can run a legacy client without a default, but an
  // inherit cell still needs that client's model (even alongside overrides).
  const missingModelHost = composeMode
    ? hosts.find(
        (host) =>
          targetState.stack.hostIds.includes(host.hostId) &&
          host.modelId !== undefined &&
          !host.modelId.trim() &&
          (
            targetState.stack.modelSelectionsByHost?.[host.hostId] ??
            targetState.stack.modelSelection
          )?.includeClientDefaults !== false,
      )
    : hosts.find(
        (host) =>
          host.modelId !== undefined &&
          !host.modelId.trim() &&
          envList.some(
            (env) =>
              targetState.environmentIds.includes(env.environmentId) &&
              env.hostId === host.hostId &&
              !env.modelId?.trim(),
          ),
      );
  const modelBlock = missingModelHost
    ? missingSwarmModelMessage(missingModelHost.name)
    : null;
  useEffect(() => {
    setPreflightModelFailure(null);
  }, [targetState]);
  const modelRepairHostId =
    missingModelHost?.hostId ?? preflightModelFailure?.hostId;

  // Generating and reusing are two independent doors into Confirm, and they
  // compose. Writing anything in the box asks for a generation (which needs
  // targets to ground on); selecting personas alone is a complete swarm on
  // its own — those journeys carry their own environments, so requiring one
  // here would block a returning user over a field their run never reads.
  const wantsGenerate = draft.trim().length > 0;
  // Counted after trim, the same way the routes count it, so the counter and
  // the 400 it exists to prevent agree on where the line is.
  const draftLength = draft.trim().length;
  const draftTooLong = draftLength > SWARM_DESCRIPTION_MAX_CHARS;
  const canGenerate =
    wantsGenerate &&
    !draftTooLong &&
    hasGenerateTargets &&
    authReadyForGeneration &&
    !generating &&
    !materializing;
  const hasSwarmName = swarmName.trim().length > 0;
  // No attaching while personas are generated from the current draft, and one
  // file at a time.
  const attachDisabled = generating || materializing || attachingFile !== null;
  const canContinue =
    generating ||
    materializing ||
    attachingFile !== null ||
    serverBlock !== null ||
    modelBlock !== null ||
    !hasSwarmName
      ? false
      : wantsGenerate
      ? canGenerate
      : reusedPersonas.length > 0;

  /** Why Continue is disabled, or the count when using only saved personas. */
  const continueHint = (() => {
    if (generating || materializing) return null;
    if (!canContinue) {
      if (attachingFile !== null) return "Reading the attached file…";
      // The notice above carries the finding and the fix; repeating it here
      // would put the same two sentences on screen twice.
      if (serverBlock) return "Pick a server to continue.";
      if (modelBlock) return modelBlock;
      if (!hasSwarmName) return "This swarm needs a name to continue.";
      if (draftTooLong) {
        return `Shorten the description to ${SWARM_DESCRIPTION_MAX_CHARS.toLocaleString()} characters to continue.`;
      }
      if (wantsGenerate) {
        if (!userId) {
          return "Sign in to generate personas with MCPJam models.";
        }
        if (!isUserReady) {
          return isEnsuringUser
            ? "Finishing account setup…"
            : "Account setup did not finish. Refresh and try again.";
        }
        return "Pick clients to generate against.";
      }
      if (personaList.length > 0) {
        return "Describe your users, or pick a persona you already have.";
      }
      return "Describe your users to continue.";
    }
    if (wantsGenerate) return null;
    const reused = reusedPersonas.length;
    return `${reused} ${reused === 1 ? "persona" : "personas"} selected`;
  })();

  const materializeArgs = useCallback(
    () => ({
      projectId,
      stackName: swarmName.trim() || draft.trim() || "Swarm setup",
      legos: targetState.stack,
      hostName: hostNameById,
      liveEnvironments: envList,
      createEnvironment,
      skillsEnabled,
      computersEnabled: sandboxImagesEnabled,
    }),
    [
      createEnvironment,
      draft,
      envList,
      hostNameById,
      projectId,
      sandboxImagesEnabled,
      skillsEnabled,
      swarmName,
      targetState.stack,
    ],
  );

  /**
   * Composer state → real `environmentIds` (plus the compat `hostIds` the
   * journey payload still carries).
   *
   * Ad-hoc rows are the path: the backend fingerprints the composition, so
   * relaunching the same setup reuses one unnamed row instead of naming a new
   * one after whatever the user typed in Describe. Two deployments can't do that
   * — one where the flag is off, one whose backend predates the mutation — and
   * both fall back to the legacy naming materializer for a release.
   */
  const resolveTargets = useCallback(async () => {
    const liveWithOverlay = (() => {
      const byId = new Map(envList.map((e) => [e.environmentId, e]));
      for (const env of createdEnvOverlay) {
        byId.set(env.environmentId, env);
      }
      return [...byId.values()];
    })();

    const legacyResolve = () =>
      resolveSwarmJourneyPayload({
        compose: composeMode,
        castleIds: targetState.environmentIds,
        legos: targetState.stack,
        liveEnvironments: liveWithOverlay,
        materialize: {
          ...materializeArgs(),
          liveEnvironments: liveWithOverlay,
        },
      });

    /**
     * Ad-hoc rows are minted UNCONDITIONALLY — `project-environments-enabled`
     * is not consulted here, and reading it was the bug.
     *
     * The backend draws the line between substrate and product, not between
     * flagged and unflagged orgs: `ensureAdhocEnvironments` carries no
     * environments gate ("launch-path substrate"), while `createEnvironment`,
     * which mints a NAMED row, does. Gating this branch on the flag therefore
     * inverted the protection — an org with Swarms but not Environments
     * skipped the ungated path and fell back to the legacy naming
     * materializer, the one mutation its backend refuses ("Environments is not
     * currently available for your organization"). With no saved environments
     * to pick either, that org could not launch a swarm at all.
     *
     * Rows such an org cannot see in `/environments` are the intended shape of
     * an ad-hoc row, not a leak: unnamed, fingerprint-deduped so relaunching a
     * setup reuses one row instead of accumulating them, and already minted
     * for these same orgs by User Testing, which never gated this call.
     *
     * Whether the BACKEND can mint stays a per-call question, answered by
     * `isAdhocUnavailable` from the deployment actually being talked to.
     */
    let resolved: Awaited<ReturnType<typeof legacyResolve>> = null;
    try {
      const composed = await resolveComposerTargets({
        state: targetState,
        liveEnvironments: liveWithOverlay,
        max: MAX_ENVIRONMENTS_PER_JOURNEY,
      });
      const payload = buildEnvJourneyPayload(
        composed.environmentIds,
        composed.environments,
      );
      resolved = payload
        ? {
            ...payload,
            environments: composed.environments,
            materialized: {
              environmentIds: composed.environmentIds,
              environments: composed.environments,
              createdIds: composed.createdIds,
              reusedIds: composed.reusedIds,
            },
          }
        : null;
    } catch (err) {
      // An old backend is the one failure worth retrying differently; every
      // other rejection is the user's to read.
      if (!isAdhocUnavailable(err)) throw err;
      resolved = await legacyResolve();
    }

    if (!resolved) return null;
    // Runs before generation and again before persisting personas/goals. The
    // launch mutation remains authoritative if the client changes afterwards.
    try {
      setPreflightModelFailure(null);
      await preflightSwarmTargets({
        environmentIds: resolved.environmentIds,
        targets: resolved.environments,
        hosts,
        resolve: (environmentId) =>
          resolveSwarmEnvironment(convex, projectId, environmentId),
      });
    } catch (error) {
      if (
        error instanceof SwarmTargetPreflightError &&
        error.code === "ENV_MODEL_REQUIRED"
      ) {
        setPreflightModelFailure(error);
      }
      throw error;
    }
    setResolvedEnvironmentIds(resolved.environmentIds);
    setResolvedEnvironments(resolved.environments);
    if (resolved.materialized?.createdIds.length) {
      const created = resolved.environments.filter((env) =>
        resolved.materialized!.createdIds.includes(env.environmentId),
      );
      setCreatedEnvOverlay((prev) => {
        const byId = new Map(prev.map((e) => [e.environmentId, e]));
        for (const env of created) byId.set(env.environmentId, env);
        return [...byId.values()];
      });
    }
    return resolved;
  }, [
    convex,
    hosts,
    projectId,
    composeMode,
    createdEnvOverlay,
    envList,
    materializeArgs,
    resolveComposerTargets,
    targetState,
  ]);

  // Continue freezes the composer for this run. Keep a remembered target for
  // the next visit if the current composer still depends on loading data.
  const shouldKeepSavedTarget =
    targetSeed.current === "pending" ||
    (targetSeed.current === "fallback" && environmentsFlag !== false);
  const continueToConfirm = useCallback(() => {
    const setup = {
      description: draft,
      targetState: shouldKeepSavedTarget
        ? (lastSetup?.targetState ?? targetState)
        : targetState,
      reusedIds: reusedPersonas.map((persona) => persona._id),
    };
    saveLastSwarmDescribeSetup(projectId, userId, setup);
    setLastSetup(setup);
    setStep("confirm");
  }, [
    draft,
    lastSetup,
    projectId,
    reusedPersonas,
    shouldKeepSavedTarget,
    targetState,
    userId,
  ]);

  const handleGenerate = useCallback(async () => {
    if (!canGenerate || inFlightRef.current) return;
    inFlightRef.current = true;
    setGenerating(true);
    setGeneratingSince(Date.now());
    setDescribeStepError(null);
    setErrorMessage(null);
    // Cleared on every attempt: a press is the one event that can mean the
    // visitor signed in since the last refusal.
    setGenerateSignInRequired(null);
    track("swarm_create_generate_started", {
      location: "swarms",
      intensity: pushIntensity,
      personaCount: preset.personaCount,
      reusedPersonas: reusedPersonas.length,
    });
    try {
      setMaterializing(true);
      const resolved = await resolveTargets();
      setMaterializing(false);
      const groundingEnvironmentId = resolved?.environmentIds[0];
      if (!groundingEnvironmentId) {
        throw new Error(
          composeMode
            ? "Could not create environments from the selected clients."
            : "Pick an environment to generate against.",
        );
      }
      const result = await generateSwarmPersonaBatch({
        projectId,
        environmentId: groundingEnvironmentId,
        personaCount: preset.personaCount,
        journeyCount: preset.journeyCount,
        description: draft.trim(),
        // Dedup hints: the slate is told what the project already has so a
        // returning user doesn't get near-copies of their own personas.
        ...(reusedPersonas.length > 0
          ? {
              existingPersonas: reusedPersonas.map((persona) => ({
                name: persona.name,
                role: persona.role,
              })),
            }
          : {}),
      });
      if (result.personas.length === 0) {
        throw new Error(
          "Generation returned no personas. Try again, or make sure the environment's servers have been connected so their tools are inspected.",
        );
      }
      // A fresh slate is a fresh set of rows to create — drop any memory of
      // what a previous attempt persisted.
      persistedTargetsRef.current = null;
      creationIssueRef.current = null;
      setCreatedTargets(null);
      setFundingNotice(null);
      persistedEnvironmentKeyRef.current = null;
      persistedSwarmIdRef.current = null;
      flowIdRef.current = null;
      // Avatar looks are minted NOW, not at persist time, so the Confirm
      // preview shows the look the persona will actually be saved with.
      setProposed(
        result.personas.map((entry, personaIndex) => ({
          key: `persona-${personaIndex}-${entry.persona.name}`,
          name: entry.persona.name,
          role: entry.persona.role,
          ...(entry.persona.notes ? { notes: entry.persona.notes } : {}),
          ...mintPersonaAvatarLook(),
          journeys: entry.journeys.map((journey, journeyIndex) => ({
            key: `journey-${personaIndex}-${journeyIndex}`,
            ...(journey.name ? { name: journey.name } : {}),
            goal: journey.goal,
          })),
        })),
      );
      track("swarm_create_generate_completed", {
        location: "swarms",
        personasRequested: preset.personaCount,
        personasReturned: result.personas.length,
      });
      continueToConfirm();
    } catch (err) {
      setMaterializing(false);
      // A model limit is owned by its dialog, which carries the same sentence
      // plus the actions that clear it. Repeating it as a card under the form
      // would say the same thing twice with nothing to act on.
      const limitDialogRaised =
        err instanceof SwarmGenerateError && err.limitDialogRaised;
      // Same argument as the limit dialog one line up, for the same reason:
      // this refusal gets its own affordance below, so repeating it in the
      // error card would say it twice and offer nothing to act on either time.
      // Asked of the error, not of its class: the proxy raises
      // `SwarmGenerateError` on some paths and `WebApiError` on others, and
      // checking only the first is what put the generic card in front of a
      // guest. `signInRemedyMessage` owns that question for both.
      const signInRefusal = signInRemedyMessage(err);
      setGenerateSignInRequired(signInRefusal);
      setDescribeStepError(limitDialogRaised || signInRefusal ? null : err);
      setErrorMessage(
        limitDialogRaised || signInRefusal
          ? null
          : err instanceof SwarmTargetMaterializeError ||
            err instanceof ComposerResolveError ||
            err instanceof SwarmGenerateError ||
            err instanceof WebApiError
          ? err.message
          : errorMessageOf(err, "Failed to generate personas."),
      );
    } finally {
      inFlightRef.current = false;
      setGenerating(false);
      setGeneratingSince(null);
    }
  }, [
    canGenerate,
    composeMode,
    continueToConfirm,
    draft,
    preset,
    projectId,
    pushIntensity,
    resolveTargets,
    reusedPersonas,
  ]);

  /**
   * The one primary action. Generation is NOT the only door into Confirm: a
   * reuse-only swarm skips it entirely, so a returning user reaches the launch
   * screen without writing a description or paying for a slate they didn't
   * ask for.
   */
  /**
   * Enter Confirm for a swarm built only from personas that already exist.
   *
   * Resolves the target FIRST, which generation has always done here and this
   * path never did. In compose mode, which is every project without
   * `project-environments-enabled`, the environment ids do not exist until this
   * call mints or matches them, so Confirm used to render with an empty
   * selection and could say nothing true: not where the swarm would run, not
   * which reused goals were being moved off the setup they were written for,
   * and not how many conversations the launch buys, since the estimate
   * multiplies by `Math.max(1, environmentCount)` and quoted a multi-client
   * fan-out as a single target.
   *
   * Ad-hoc rows are fingerprint-deduped, so resolving here reuses the row the
   * launch would have minted moments later rather than accumulating one per
   * visit. Generation already pays exactly this cost at exactly this point.
   *
   * Best effort, and deliberately NON-BLOCKING. A reuse-only swarm is allowed
   * to reach Confirm with no target at all — its goals carry their own, and
   * `canContinue` says as much. Failing the step here would strand exactly the
   * returning user that rule exists to protect, over a target their run may
   * never need. So a throw is swallowed: Confirm then discloses nothing about
   * the target, which is what it did before this existed, and the launch
   * reports the failure as loudly as it always has.
   */
  const handleContinueReused = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setMaterializing(true);
    setErrorMessage(null);
    setDescribeStepError(null);
    try {
      await resolveTargets();
    } catch {
      // Intentionally ignored — see above. `resolveTargets` throws before it
      // publishes anything, so there is no half-resolved target to clean up.
    } finally {
      setMaterializing(false);
      inFlightRef.current = false;
    }
    persistedTargetsRef.current = null;
    creationIssueRef.current = null;
    setCreatedTargets(null);
    setFundingNotice(null);
    persistedSwarmIdRef.current = null;
    flowIdRef.current = null;
    setProposed([]);
    continueToConfirm();
  }, [continueToConfirm, resolveTargets]);

  const handleContinue = useCallback(() => {
    if (!canContinue) return;
    targetSeed.current = "ready";
    if (wantsGenerate) {
      void handleGenerate();
      return;
    }
    void handleContinueReused();
  }, [canContinue, handleContinueReused, handleGenerate, wantsGenerate]);

  const handleLaunch = useCallback(
    async (payload: ConfirmLaunchPayload) => {
      if (inFlightRef.current) return;
      // Pre-check the project cap BEFORE any write: a full project would
      // otherwise fail partway through, leaving some personas created.
      if (personaList.length + proposed.length > MAX_PERSONAS_PER_PROJECT) {
        setErrorMessage(
          `This project is at its limit of ${MAX_PERSONAS_PER_PROJECT} personas. Delete some before creating ${proposed.length} more.`,
        );
        return;
      }

      // Claim the in-flight latch BEFORE the first await. `resolveTargets` can
      // create environment rows, and until it settles the exits (Cancel and the
      // ← Swarms link) stay live — leaving there would fire the discard toast
      // while this launch keeps running. `disabled={launching}` only closes that
      // window if the flag is held for the whole of it, preflight included.
      inFlightRef.current = true;
      setLaunching(true);
      setPlannedRows(
        swarmLaunchRows(proposed, payload.reusedTargets, persistedTargetsRef.current),
      );
      setDraftRuns([]);
      setStep("running");

      // The preflight has two bail-outs — a `resolveTargets` throw, and no
      // resolvable host — and BOTH must release the latch or the exits stay
      // disabled forever. `finally` releases it on every exit that doesn't set
      // `readyToLaunch`, so no early return here (now or added later) can leak
      // it. The launch path below carries its own finally.
      let envPayload: { environmentIds: string[]; hostIds: string[] } | null =
        null;
      let readyToLaunch = false;
      try {
        // Minted before anything is written, in the commit that opens the
        // Running step, so the draft holds it before the first row exists: a
        // reload then replays those rows instead of writing them twice.
        flowIdRef.current ??= crypto.randomUUID();
        if (
          proposed.length > 0 ||
          composeMode ||
          targetState.environmentIds.length > 0
        ) {
          const resolved = await resolveTargets();
          envPayload = resolved
            ? {
                environmentIds: resolved.environmentIds,
                hostIds: resolved.hostIds,
              }
            : null;
        }
        if (!envPayload && proposed.length > 0) {
          setErrorMessage(
            "The selected environments can't be resolved to hosts. Go back and pick an environment or clients with a compatible host.",
          );
        } else {
          readyToLaunch = true;
        }
      } catch (err) {
        setErrorMessage(
          err instanceof SwarmTargetMaterializeError ||
            err instanceof ComposerResolveError
            ? err.message
            : errorMessageOf(err, "Could not resolve environments for launch."),
        );
      } finally {
        if (!readyToLaunch) {
          inFlightRef.current = false;
          setLaunching(false);
          setStep("confirm");
        }
      }
      if (!readyToLaunch) return;

      setErrorMessage(null);
      setFundingNotice(null);

      let firstError: string | null = null;
      /**
       * Why a persona or goal was not created, now or on the attempt that made
       * the goals this launch runs. Kept apart from `firstError` so a launch
       * that otherwise went through still says it.
       */
      let creationIssue: string | null = null;
      let targets: LaunchTarget[] = [];
      let reply: SwarmLaunchReply | null = null;
      /** Why the launch call was refused, when it was. */
      let refusal: unknown = null;

      // Every exit from here has to clear the latch. Without the finally, an
      // unexpected throw would leave the button spinning on "Creating &
      // launching…" with Cancel disabled — the user's only escape a reload.
      try {
        // Already minted with the preflight above, so this reads it. OUTSIDE
        // the retry branch below: a retry has to reuse the same keys, or the
        // backend can't recognise the replay.
        flowIdRef.current ??= crypto.randomUUID();
        const flowId = flowIdRef.current;

        // The authoring container, written ONCE per launch and — critically —
        // OUTSIDE the retry branch below. That branch is skipped wholesale on a
        // retry, so anything placed inside it never runs on the attempt that
        // actually succeeds. Idempotent, so a retry replays the same row.
        if (!persistedSwarmIdRef.current) {
          try {
            persistedSwarmIdRef.current = await onCreateSwarm({
              // The Describe step's own required field, trimmed to the
              // backend's cap. The fallbacks are belt-and-braces: Continue is
              // gated on a non-empty name, so neither should be reachable.
              name:
                swarmName.trim().slice(0, SWARM_NAME_MAX) ||
                draft.trim().slice(0, SWARM_NAME_MAX) ||
                "Swarm",
              ...(draft.trim() ? { description: draft.trim() } : {}),
              ...(envPayload?.environmentIds.length
                ? { environmentIds: envPayload.environmentIds }
                : {}),
              config: {
                sessionsPerTarget: DEFAULT_SWARM_ITERATIONS,
                maxTurns: preset.maxTurns,
                setupWrites: true,
              },
              ...(payload.judgeConfig
                ? { judgeConfig: payload.judgeConfig }
                : {}),
              ...(payload.rubric.length > 0
                ? { rubric: serializeRubricForWire(payload.rubric) }
                : {}),
              idempotencyKey: `${flowId}:swarm`,
            });
          } catch (err) {
            // Provenance, not execution: a swarm row we couldn't write is not
            // a reason to refuse to launch the runs the user asked for. The
            // journeys are simply created without a container.
            firstError ??= errorMessageOf(
              err,
              "The swarm record could not be created.",
            );
          }
        }
        const swarmRefId = persistedSwarmIdRef.current;

        if (persistedTargetsRef.current) {
          targets = persistedTargetsRef.current;
          creationIssue = creationIssueRef.current;
          if (creationIssue) firstError ??= creationIssue;
        } else {
          // Reused journeys get this swarm's GRADING merged into their own
          // rubric — additive, structurally deduped, so existing criterion ids
          // (and their cross-run trends) survive and relaunching is
          // idempotent. Shared ids across journeys are what let Findings roll a
          // criterion up across the whole swarm; a reused journey graded on its
          // own rubric alone would silently sit outside every rollup.
          //
          // Their ENVIRONMENTS are deliberately NOT rewritten. The Describe
          // selection applies to this launch only, and it now rides as a run
          // parameter (`environmentIds` on launch) instead of being stamped
          // onto the definition. Rewriting a shared journey's stored fan-out to
          // satisfy one launch changed it for every future run and for everyone
          // else — a run parameter masquerading as a definition edit.
          const existingRubricByJourney = new Map(
            payload.reusedGrading.map((row) => [
              row.journeyId,
              row.existingRubric,
            ]),
          );

          for (const target of payload.reusedTargets) {
            const patch: {
              rubric?: ReturnType<typeof serializeRubricForWire>;
              judgeConfig?: GoalJudgeConfig;
            } = {};

            if (payload.rubric.length > 0) {
              const existing = existingRubricByJourney.get(target.journeyId);
              // Absent grading means Confirm never resolved this journey's
              // rubric. Merging against `[]` would REPLACE the author's
              // criteria with the swarm's — skip instead of guessing.
              if (existing) {
                const merged = mergeRubrics(existing, payload.rubric);
                // `mergeRubrics` only ever appends, so an unchanged length is
                // an exact no-op test — and it can't be fooled by label
                // normalization the way comparing serialized rows would be.
                if (merged.length !== existing.length) {
                  patch.rubric = serializeRubricForWire(merged);
                }
              }
            }

            // Only when the author set one. Absent must leave the journey's
            // own judge alone, and `null` would CLEAR it. A pick is layered
            // onto the goal's own judge, never sent in its place.
            if (payload.judgeConfig)
              patch.judgeConfig = reusedGoalJudgeConfig(
                target.judgeConfig,
                payload.judgeConfig,
              );

            if (Object.keys(patch).length > 0) {
              try {
                await onUpdateJourney(target.journeyId, patch);
              } catch (err) {
                firstError ??= errorMessageOf(
                  err,
                  "A reused goal could not be updated for this swarm.",
                );
                // Only the grading update can fail here now. The run is still
                // the one the user asked for, so it goes ahead with the goal's
                // previous grading rather than being dropped. (The environment
                // selection can no longer fail at this point — it is applied at
                // launch, where a rejection fails that launch loudly.)
              }
            }
            targets.push(target);
          }

          for (const persona of proposed) {
            const journeys = persona.journeys.filter((journey) =>
              journey.goal.trim(),
            );
            // Draft rows with blank goals are authoring placeholders — skip
            // the whole persona rather than create an empty shell.
            if (journeys.length === 0) continue;
            // What this persona's goals are born with. Kept on each created
            // target so a counter moved after the first launch attempt can
            // still reach the launch (see `withChosenIterations`).
            const bornIterations =
              iterationsByPersona[persona.key] ?? DEFAULT_SWARM_ITERATIONS;

            let personaRefId: string;
            try {
              personaRefId = await onCreatePersona({
                name: persona.name,
                role: persona.role,
                ...(persona.notes ? { notes: persona.notes } : {}),
                avatarShape: persona.avatarShape,
                avatarPalette: persona.avatarPalette,
                // `persona.key` is the stable local id these proposals were
                // minted with, so a retry derives the SAME key and replays the
                // row instead of creating a near-identical twin.
                idempotencyKey: `${flowId}:persona:${persona.key}`,
              });
            } catch (err) {
              creationIssue ??= errorMessageOf(
                err,
                "A persona could not be created.",
              );
              const error = errorMessageOf(
                err,
                "The persona could not be created. Try again from swarm setup.",
              );
              setPlannedRows((rows) =>
                rows.map((row) =>
                  row.personaId === persona.key
                    ? { ...row, status: "failed", error }
                    : row,
                ),
              );
              firstError ??= creationIssue;
              continue;
            }
            for (const journey of journeys) {
              // The swarm-level rubric is stamped onto every journey (shared
              // ids are what let Findings roll a criterion up across the
              // swarm). Generation may still emit per-tool suggestedChecks;
              // this flow does not carry or stamp them.
              const criteria = payload.rubric.slice(0, MAX_RUBRIC_CRITERIA);
              const rubricWire =
                criteria.length > 0
                  ? serializeRubricForWire(criteria)
                  : undefined;
              try {
                const journeyId = await onCreateJourney(personaRefId, {
                  ...(journey.name ? { name: journey.name } : {}),
                  goal: journey.goal,
                  hostIds: envPayload!.hostIds,
                  environmentIds: envPayload!.environmentIds,
                  config: {
                    sessionsPerTarget: bornIterations,
                    maxTurns: preset.maxTurns,
                    setupWrites: true,
                  },
                  ...(payload.judgeConfig
                    ? { judgeConfig: payload.judgeConfig }
                    : {}),
                  // Empty ⇒ omit, never `[]`: a stored empty rubric reads as
                  // "graded against nothing" rather than ungraded.
                  ...(rubricWire ? { rubric: rubricWire } : {}),
                  ...(swarmRefId ? { swarmRefId } : {}),
                  idempotencyKey: `${flowId}:journey:${persona.key}:${journey.key}`,
                });
                const goalLabel =
                  journey.name?.trim() || journey.goal.slice(0, 40);
                targets.push({
                  journeyId,
                  launchProgressKey: `${persona.key}:${journey.key}`,
                  label: `${persona.name} · ${goalLabel}`,
                  goalLabel: journey.name?.trim() || journey.goal.trim(),
                  personaId: personaRefId,
                  personaName: persona.name,
                  personaRole: persona.role,
                  avatarShape: persona.avatarShape,
                  avatarPalette: persona.avatarPalette,
                  iterationsKey: persona.key,
                  bornIterations,
                });
              } catch (err) {
                creationIssue ??= errorMessageOf(
                  err,
                  "A goal could not be created.",
                );
                const error = errorMessageOf(
                  err,
                  "The goal could not be created. Try again from swarm setup.",
                );
                setPlannedRows((rows) =>
                  rows.map((row) =>
                    row.key === `${persona.key}:${journey.key}`
                      ? { ...row, status: "failed", error }
                      : row,
                  ),
                );
                firstError ??= creationIssue;
              }
            }
          }
          // Remember what landed so a retry only re-launches. Skipped when
          // nothing was created — there the rows genuinely don't exist yet and
          // retrying creation is the right behavior. Tie the cache to the env
          // selection so adding Cursor later can't relaunch Excal-only rows.
          if (targets.length > 0) {
            persistedTargetsRef.current = targets;
            creationIssueRef.current = creationIssue;
            setCreatedTargets(targets);
            persistedEnvironmentKeyRef.current = environmentSelectionKey;
          }
        }

        // The goals a previous attempt created are frozen; the iterations
        // beside them are not. Confirm stays editable after a stop for review,
        // so a counter moved since reaches the preview and the launch here.
        targets = withChosenIterations(targets, iterationsByPersona);

        // One call launches every goal. The server checks the sponsored split
        // against the one Confirm showed, starts the first goal and replies,
        // then starts the rest in this order: one at a time when any
        // conversation is sponsored, so each run gets the count it was priced
        // at. A refusal means nothing started.
        if (targets.length > 0) {
          const request = newSwarmLaunchRequest({
            projectId,
            swarmId: swarmRefId,
            targets,
            environmentIds: envPayload?.environmentIds ?? null,
            shownSponsored: payload.funding.shownSponsored,
            ...(mcpTraffic ? {
              mcpTraffic: {
                ...(mcpTraffic.rate ? { requestsPerMinute: Number(mcpTraffic.rate) } : {}),
                backoff: mcpTraffic.backoff,
              },
            } : {}),
          });
          try {
            reply = await launchSwarmRun({
              ...request,
              idempotencyKey: newSwarmLaunchKey(
                flowId,
                launchAttemptRef.current,
                request,
              ),
            });
          } catch (err) {
            refusal = err;
          }
        }
      } catch (err) {
        firstError ??= errorMessageOf(err, "The swarm could not be launched.");
      } finally {
        inFlightRef.current = false;
        setLaunching(false);
      }

      track("swarm_create_launched", {
        location: "swarms",
        journeys: targets.length,
        runs:
          reply?.launch.goals.filter((goal) => goal.status === "started")
            .length ?? 0,
        intensity: pushIntensity,
      });

      // Started: stay on Running, where the rows follow the server as it
      // starts the rest, after the tab closes too.
      if (reply && reply.launch.state !== "failed") {
        setServerLaunch({
          swarmRunId: reply.swarmRunId,
          reply: reply.launch,
          creationIssue,
        });
        return;
      }

      // Nothing started, so Confirm says why.
      if (startsAfresh(refusal, reply)) launchAttemptRef.current += 1;
      setStep("confirm");
      const fundingRefusal = fundingRefusalNotice(refusal);
      if (fundingRefusal) {
        // Re-read the split so Confirm shows the one a new launch would get.
        setFundingNotice(fundingRefusal);
        setFundingRefreshKey((key) => key + 1);
        // A goal that failed earlier in this pass is often why the split moved;
        // without it a deterministic failure loops on "review the split".
        const alsoFailed = failedGoalError(refusal) ?? firstError;
        if (alsoFailed) setErrorMessage(alsoFailedNotice(alsoFailed));
        return;
      }
      // The dialog IS the explanation, and it names the fix. A banner saying
      // the requests "were rejected" adds nothing and reads as a second,
      // unrelated failure.
      if (refusal instanceof LaunchJourneyRunError && refusal.limitDialogRaised) {
        return;
      }
      // What refused the launch: the plan's problems, the first goal's error,
      // or the launch call's own.
      const reason = reply
        ? reply.launch.goals.find((goal) => goal.error)?.error?.message
        : refusal !== null
          ? (launchProblemsText(refusal) ??
            errorMessageOf(refusal, "A run could not be launched."))
          : undefined;
      if (reason) {
        firstError = firstError
          ? `${reason} ${alsoFailedNotice(firstError)}`
          : reason;
      }
      // Nothing is running, so leaving the flow would strand the user on an
      // empty view with no explanation. Rows that DID land are real, and the
      // copy has to say so — otherwise Retry looks like it will re-create
      // them.
      const created = persistedTargetsRef.current?.length ?? 0;
      setErrorMessage(
        `No runs were launched. ${
          firstError ?? "The launch requests were rejected."
        }` +
          (created > 0
            ? ` The ${
                created === 1 ? "goal was" : `${created} goals were`
              } created. Retrying launches only ${
                created === 1 ? "it" : "them"
              }.`
            : ""),
      );
    },
    [
      composeMode,
      environmentSelectionKey,
      onCreateJourney,
      onCreatePersona,
      onUpdateJourney,
      iterationsByPersona,
      mcpTraffic,
      personaList.length,
      preset,
      projectId,
      proposed,
      pushIntensity,
      resolveTargets,
      targetState.environmentIds.length,
    ],
  );

  const hasModifiedUserInput =
    draft.trim() !== (lastSetup?.description.trim() ?? "") ||
    personaList.some(
      (persona) =>
        reusedIds.includes(persona._id) !==
        (lastSetup?.reusedIds.includes(persona._id) ?? false),
    );
  const hasResumableWork =
    step !== "describe" ||
    nameEdited ||
    hasModifiedUserInput ||
    proposed.length > 0 ||
    launchedRuns.length > 0 ||
    generatingSince !== null ||
    attachingFile !== null ||
    interruptedFile !== null ||
    targetSeed.current === "ready" ||
    targetState.environmentIds.length > 0 ||
    targetState.stack.hostIds.length > 0;

  /**
   * Whether the USER has started a draft — the gate for the discard toast, and
   * deliberately NARROWER than `hasResumableWork`. That flag counts the
   * auto-seeded target (so a remount restores it), but the seed is not the
   * user's doing: opening the flow and leaving without typing, picking a
   * persona, or generating discards nothing worth announcing.
   */
  const hasUserDraft =
    step !== "describe" ||
    nameEdited ||
    hasModifiedUserInput ||
    proposed.length > 0 ||
    launchedRuns.length > 0 ||
    generatingSince !== null;

  /**
   * Mirror the resumable flow into session storage on every change, so a
   * remount picks up where the user was instead of at Describe.
   *
   * The retry-identity refs are READ here rather than tracked as deps: each is
   * assigned immediately before the state update that lands in the same commit
   * (the flow id before `setStep("running")`, the created goals before
   * `setCreatedTargets`, a new attempt before `setStep("confirm")`), so this
   * write always sees the current values.
   */
  useEffect(() => {
    if (!userId) return;
    if (!hasResumableWork) {
      clearNewSwarmFlowDraft(projectId, userId);
      return;
    }
    const nextDraft = {
      // Until the server answers there is no swarm run to come back to.
      step: launching && !serverLaunch ? "confirm" : step,
      name: swarmName,
      nameEdited,
      description: draft,
      targetState:
        targetSeed.current === "fallback" ? emptyComposerState() : targetState,
      targetInitialized: targetSeed.current === "ready",
      resolvedEnvironmentIds,
      resolvedEnvironments,
      createdEnvOverlay,
      pushIntensity,
      iterationsByPersona,
      ...(mcpTraffic ? { mcpTraffic } : {}),
      reusedIds,
      proposed,
      launchedRuns,
      launching,
      runLabels: [...runLabels.entries()],
      generatingSince,
      attachingFile: attachingFile ?? interruptedFile,
      launch: {
        flowId: flowIdRef.current,
        swarmId: persistedSwarmIdRef.current,
        swarmRunId: serverLaunch?.swarmRunId ?? null,
        launchAttempt: launchAttemptRef.current,
        targets: persistedTargetsRef.current,
        environmentKey: persistedEnvironmentKeyRef.current,
      },
    };
    saveNewSwarmFlowDraft(projectId, nextDraft, userId);
  }, [
    attachingFile,
    interruptedFile,
    createdEnvOverlay,
    createdTargets,
    draft,
    generatingSince,
    hasResumableWork,
    iterationsByPersona,
    mcpTraffic,
    nameEdited,
    launchedRuns,
    launching,
    projectId,
    proposed,
    pushIntensity,
    resolvedEnvironmentIds,
    resolvedEnvironments,
    reusedIds,
    runLabels,
    serverLaunch,
    step,
    swarmName,
    targetState,
    userId,
  ]);

  /** Leaving the flow ends it — the draft is for remounts, not for history. */
  const leaveFlow = useCallback(() => {
    // The chokepoint every exit shares — Cancel, the ← Swarms link, and any
    // added later. A row-creating operation in flight must not be abandoned
    // here: `handleGenerate`/`handleLaunch` await `resolveTargets` (which mints
    // ad-hoc environment rows) and then write personas/runs, so navigating away
    // — and firing the discard toast — while they run would leave rows created
    // after the UI said the draft was gone. The exit buttons are disabled for
    // this too, but guarding at the chokepoint is what keeps the NEXT exit safe
    // without anyone remembering to gate it.
    if (launching || generating || materializing) return;
    // Read the "is there anything to discard" signal BEFORE clearing the draft.
    const hadDraft = hasUserDraft;
    const keptGoals = (persistedTargetsRef.current?.length ?? 0) > 0;
    clearNewSwarmFlowDraft(projectId, userId);
    // Only announce a discard when there was actually a draft to discard.
    // Opening the flow and leaving it untouched discards nothing, and a notice
    // for that is just noise — the sibling discard toast one component over
    // (new-swarm-confirm-step.tsx) is gated on dirtiness the same way. Both
    // exits (Cancel and the ← Swarms header link) land here, and a discard is
    // not a success, so `toast.info`. After a failed launch the rows that
    // landed are real and stay, so the copy then names the draft, not the goals.
    if (hadDraft) {
      toast.info(
        keptGoals
          ? "Swarm draft discarded. Goals you created were kept."
          : "New swarm draft discarded",
      );
    }
    onCancel();
  }, [
    launching,
    generating,
    materializing,
    hasUserDraft,
    onCancel,
    projectId,
    userId,
  ]);

  /**
   * Set once the launched runs all reach a terminal state, so the rail can
   * draw a checkmark on "Run swarm" instead of leaving it mid-flight. Owned
   * here because the rail is the wizard's, not the running step's.
   */
  const [runsComplete, setRunsComplete] = useState(false);

  // Once the server has replied, leaving is safe: it starts the rest of the
  // goals without this tab.
  const swarmRunId = serverLaunch?.swarmRunId ?? null;
  const leaveRunning = useCallback(() => {
    if (inFlightRef.current) return;
    clearNewSwarmFlowDraft(projectId, userId);
    onDone(runLabels, swarmRunId);
  }, [onDone, projectId, runLabels, swarmRunId, userId]);

  // Labels ride along exactly as they do on `leaveRunning`: this is a leave
  // too, so the Sessions grouping must still be able to name the runs.
  const openRunningSession = useCallback(
    (sessionId: string) => {
      if (inFlightRef.current) return;
      onOpenSession({ sessionId, swarmRunGroupId: swarmRunId, runLabels });
    },
    [onOpenSession, runLabels, swarmRunId],
  );

  const activeStepIndex = step === "describe" ? 0 : step === "confirm" ? 1 : 2;

  const goToStep = useCallback(
    (index: number) => {
      if (launching || generating || materializing) return;
      // Once runs are live, don't rewind to Confirm (they'd re-launch).
      if (step === "running") return;
      if (index >= activeStepIndex) return;
      if (index === 0) {
        setErrorMessage(null);
        setDescribeStepError(null);
        setStep("describe");
      }
    },
    [activeStepIndex, generating, launching, materializing, step],
  );

  /**
   * Which steps the stepper offers as a way back. "Already visited" is not the
   * same as "safe to revisit": rewinding out of Running would re-launch the
   * runs, so only earlier authoring steps qualify.
   */
  const canReturnToStep = useCallback(
    (index: number) => {
      if (launching || generating || materializing) return false;
      if (step === "running") return false;
      return index < activeStepIndex;
    },
    [activeStepIndex, generating, launching, materializing, step],
  );

  /**
   * Back link + stepper, built once and placed by whichever step renders it.
   * Describe and Confirm each own their own centered column, so the header has
   * to sit inside that column to line up with the form — which rules out a
   * full-width bar above them.
   */
  const flowHeader = (
    <>
      <button
        type="button"
        onClick={leaveFlow}
        // Disabled for the whole of any row-creating operation, not just
        // launch. `flowHeader` also renders on Describe, where `handleGenerate`
        // awaits `resolveTargets` and writes personas — leaving mid-generation
        // would fire the discard toast over a running batch, the same race this
        // guards for launch. Matches `goToStep`'s own gate. A disabled button is
        // skipped by most screen readers, so point at the visible progress line
        // for the reason (a `title` can't: `pointer-events-none` suppresses it).
        disabled={launching || generating || materializing}
        aria-describedby={
          generating || materializing
            ? "new-swarm-generate-progress"
            : undefined
        }
        className="flex w-fit items-center gap-1 text-sm font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
        data-testid="new-swarm-back-to-swarms"
      >
        <ChevronLeft className="size-3.5" />
        Swarms
      </button>
      <ProgressStepper
        steps={CREATE_STEPS}
        activeIndex={activeStepIndex}
        onStepSelect={goToStep}
        isStepSelectable={canReturnToStep}
        ariaLabel="New swarm progress"
        testId="new-swarm-progress"
      />
    </>
  );

  const runningFallbackColumns = useMemo(() => {
    return environmentIds.flatMap((environmentId) => {
      const env = envListForPayload.find(
        (entry) => entry.environmentId === environmentId,
      );
      if (!env) return [];
      return [
        {
          key: `environment:${environmentId}`,
          hostId: env.hostId,
          label: environmentLabel(env, { hostName: hostNameById }),
        },
      ];
    });
  }, [envListForPayload, environmentIds, hostNameById]);

  /**
   * Every environment row in the project, INCLUDING ad-hoc ones, keyed by id.
   *
   * Named-only lists are right for pickers; this is a LOOKUP, and the rows it
   * must answer for are exactly the ones a picker hides. Whenever the
   * environments flag is off, which is every project but one, a reused goal was
   * set up against an ad-hoc row minted from a client and a server group.
   * Without those rows Confirm cannot name where a goal runs today, and cannot
   * compare its client or server group against where this launch will run it.
   *
   * Rows this flow just minted are layered on top, because the mutation returns
   * them before the query that lists them catches up. Appending rather than
   * prepending keeps every other row's `#n` stable.
   */
  const environmentRowsById = useMemo(() => {
    const byId = new Map<string, ProjectEnvironmentView>();
    for (const env of allEnvironments ?? []) byId.set(env.environmentId, env);
    for (const env of envListForPayload) byId.set(env.environmentId, env);
    const rows = [...byId.values()];
    const labels = environmentLabelsById(rows, { hostName: hostNameById });
    const out = new Map<string, EnvironmentMoveRow>();
    for (const env of rows) {
      out.set(env.environmentId, {
        environmentId: env.environmentId,
        label:
          labels.get(env.environmentId) ??
          environmentLabel(env, { hostName: hostNameById }),
        hostId: env.hostId,
        serverAttachmentId: env.serverAttachmentId ?? null,
      });
    }
    return out;
  }, [allEnvironments, envListForPayload, hostNameById]);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="new-swarm-create-flow"
    >
      {/* Describe and Confirm carry `flowHeader` inside their own column.
          Running keeps this thin stepper — the matrix + stream live below. */}
      {step === "running" ? (
        <div className="shrink-0 border-b border-border/60 bg-muted/15 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-4">
            <ProgressStepper
              steps={CREATE_STEPS}
              activeIndex={activeStepIndex}
              activeComplete={runsComplete}
              onStepSelect={goToStep}
              isStepSelectable={canReturnToStep}
              ariaLabel="New swarm progress"
              className="min-w-0 flex-1"
              testId="new-swarm-progress"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0"
              disabled={launching}
              onClick={leaveRunning}
            >
              Leave
            </Button>
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          "min-h-0 flex-1 bg-background",
          step === "confirm" || step === "running"
            ? "overflow-hidden"
            : "overflow-y-auto",
        )}
      >
        {step === "running" ? (
          <NewSwarmRunningStep
            organizationId={organizationId}
            projectId={projectId}
            runs={launchedRuns}
            launching={launching}
            launchRows={launchRows}
            fallbackColumns={runningFallbackColumns}
            environments={envList}
            hosts={hosts}
            launchNotice={launchNotice}
            onLeave={leaveRunning}
            onOpenSession={openRunningSession}
            onRunsComplete={() => setRunsComplete(true)}
            swarmRunId={serverLaunch?.swarmRunId ?? null}
            mcpTrafficServers={launchRecord?.mcpTrafficServers}
          />
        ) : step === "confirm" ? (
          <NewSwarmConfirmStep
            organizationId={organizationId}
            proposed={proposed}
            onProposedChange={setProposed}
            reusedPersonas={reusedPersonas}
            onRemoveReused={(personaId) =>
              setReusedIds((ids) => ids.filter((id) => id !== personaId))
            }
            iterationsByPersona={iterationsByPersona}
            mcpTraffic={mcpTraffic}
            onMcpTrafficChange={setMcpTraffic}
            onIterationsChange={handleIterationsChange}
            environmentCount={environmentIds.length}
            environmentIds={environmentIds}
            environmentRowsById={environmentRowsById}
            hostNameById={hostNameById}
            launching={launching}
            errorMessage={errorMessage}
            // Back is the same move as the Describe breadcrumb, so it goes
            // through `goToStep`: it clears the launch error too. Describe
            // renders `errorMessage` as well, and an error the user has
            // already walked away from reads there as a fresh failure of the
            // step they just landed on.
            onBack={() => goToStep(0)}
            onLaunch={(payload) => void handleLaunch(payload)}
            header={flowHeader}
            // Everything Confirm needs to add and edit personas without
            // leaving the page (BB-122).
            availablePersonas={personaList}
            onAddReused={(personaId) =>
              setReusedIds((ids) =>
                ids.includes(personaId) ? ids : [...ids, personaId],
              )
            }
            onSaveReusedPersona={onSaveExistingPersona}
            onSaveReusedGoal={async (journeyRefId, goal) => {
              await onUpdateJourney(journeyRefId, { goal });
            }}
            projectId={projectId}
            judgeConfig={judgeConfig}
            onJudgeConfigChange={setJudgeConfig}
            createdTargets={createdTargets}
            fundingRefreshKey={fundingRefreshKey}
            fundingNotice={fundingNotice}
          />
        ) : (
          <NewSwarmDescribeStep
            header={flowHeader}
            description={draft}
            onDescriptionChange={setDraft}
            descriptionTooLong={draftTooLong}
            personas={personaList}
            selectedPersonas={reusedPersonas}
            onTogglePersona={(personaId) =>
              setReusedIds((ids) =>
                ids.includes(personaId)
                  ? ids.filter((id) => id !== personaId)
                  : [...ids, personaId],
              )
            }
            attachDisabled={attachDisabled}
            attachError={attachError}
            onAttach={attachFile}
            environment={
              <SwarmTargetComposer
                projectId={projectId}
                environments={envList}
                environmentsLoading={environments === undefined}
                value={targetState}
                onChange={handleTargetChange}
                disabled={generating || materializing}
                serverBlock={serverBlock}
                required
              />
            }
          >
            {/* `errorMessage` is a bare string from a dozen call sites, most of
                which are not environment failures — `ErrorCard` takes one and
                runs it through `describeError`, so this still gains the
                container, icon and details disclosure that make a long backend
                sentence readable instead of a wall of red text. */}
            {generateSignInRequired ? (
              <GuestSignInMessage
                compact
                message={generateSignInRequired}
                location="swarm_create_generate"
              />
            ) : null}

            {describeStepError || errorMessage ? (
              <ErrorCard error={describeStepError ?? errorMessage} />
            ) : null}
            {modelRepairHostId ? (
              <Button
                type="button"
                variant="link"
                onClick={() => navigate(buildHostsPath(modelRepairHostId))}
              >
                Edit client
              </Button>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-3">
              {generating || materializing ? (
                <p
                  id="new-swarm-generate-progress"
                  className="mr-auto text-sm leading-relaxed text-muted-foreground"
                  data-testid="new-swarm-generate-progress"
                >
                  {generationProgressLine({
                    stage: materializing ? "targets" : "personas",
                    elapsedSeconds: generationElapsedSeconds,
                    personaCount: preset.personaCount,
                    journeyCount: preset.journeyCount,
                  })}
                </p>
              ) : continueHint ? (
                <p
                  id="new-swarm-continue-hint"
                  data-testid="new-swarm-continue-hint"
                  // One slot, two jobs. As a summary it stays muted; as the
                  // only on-screen account of why Continue won't move it
                  // shouldn't read like incidental helper text.
                  className={cn(
                    "mr-auto text-sm leading-relaxed",
                    canContinue ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {continueHint}
                </p>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                onClick={leaveFlow}
                // Same gate as the ← Swarms link: leaving mid-generation would
                // strand a running batch (`leaveFlow` refuses it either way, but
                // the button has to LOOK unavailable too).
                disabled={launching || generating || materializing}
                aria-describedby={
                  generating || materializing
                    ? "new-swarm-generate-progress"
                    : undefined
                }
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!canContinue}
                data-testid="new-swarm-continue"
                // Tie the reason to the control it blocks: a disabled button
                // is skipped by most screen readers, so the sentence beside
                // it is the only account of what's missing.
                aria-describedby={
                  continueHint ? "new-swarm-continue-hint" : undefined
                }
                onClick={handleContinue}
              >
                {generating || materializing ? (
                  <>
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    {materializing && !generating
                      ? "Preparing targets…"
                      : "Generating…"}
                  </>
                ) : (
                  "Continue"
                )}
              </Button>
            </div>
          </NewSwarmDescribeStep>
        )}
      </div>
    </div>
  );
}
