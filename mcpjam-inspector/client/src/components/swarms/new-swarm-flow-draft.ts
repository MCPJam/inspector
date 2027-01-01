/**
 * Remount-durable draft of the New swarm create flow.
 *
 * The flow's whole state lives in component state, and the surfaces above it
 * unmount for reasons that have nothing to do with the user: every Convex
 * `useQuery` re-resolves to `undefined` after a websocket reconnect (the client
 * throws its remote query set away in `onOpen`), and a backgrounded tab is
 * reconnected on return — so the route's "still deciding who you are" spinner
 * takes the subtree down mid-flow and the generated personas go with it. Work
 * the user already paid a model call for must not depend on the tab staying in
 * the foreground, so the resumable part of the flow is mirrored here.
 *
 * `sessionStorage`, like {@link module:lib/environment-draft-seed}: the draft has
 * to survive a remount AND a reload of `/swarms/new` (both land on the same tab)
 * but must die with the tab — a week-old slate silently reappearing on Confirm
 * would be its own bug. `savedAt` bounds the same risk within a long-lived tab.
 *
 * ONE project's flow is stored at a time: the flow is a full-page route, so a
 * second project's draft can only exist after the user left the first, and
 * keying by project (rather than accumulating a map) means a stale entry can
 * never be resurrected by switching back.
 *
 * The launch bookkeeping (`launch`) is here for a sharper reason than
 * convenience: those ids are what make a relaunch idempotent. Losing them to a
 * remount is what would create a SECOND persona and journey per proposal on the
 * retry — the gap the in-memory refs called out and could not close.
 */
import {
  composerStateFromEnvironments,
  emptyModelSelection,
  parseStoredModelSelection,
  type EnvironmentComposerState,
} from "@/components/environment-composer/environment-stack";
import type {
  LaunchTarget,
  ProposedPersona,
} from "@/components/swarms/new-swarm-confirm-step";
import type { SwarmLaunchedRun } from "@/components/swarms/new-swarm-running-step";
import {
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
  type SwarmPushIntensity,
} from "@/components/swarms/swarm-intensity";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { isNamedEnvironment } from "@/lib/environment-label";

const STORAGE_KEY = "mcp-new-swarm-flow-draft";
const LAST_SETUP_STORAGE_KEY = "mcp-swarm-last-describe";
const DRAFT_VERSION = 1;
/** A tab left open across a working day resumes nothing. */
const DRAFT_MAX_AGE_MS = 4 * 60 * 60 * 1000;

export type NewSwarmFlowStep = "describe" | "confirm" | "running";

/**
 * The identity of an environment SELECTION, for cache invalidation.
 *
 * The create flow resolves environments and creates journeys against them, then
 * caches both. That cache is keyed on this string, so anything that changes
 * WHICH EXECUTION the user asked for must change the key — otherwise a confirm
 * after the edit relaunches rows built for the previous setup.
 *
 * Extracted from the flow component because getting it wrong is silent: the
 * flow still works, it just runs the wrong thing. A pure function can be tested
 * against that.
 *
 * Ids that the resolver treats as a SET are sorted; `skillIds` is not, because
 * the resolver iterates them in order into `composeSkillChannels`.
 */
export function buildEnvironmentSelectionKey(input: {
  composeMode: boolean;
  environmentIds: readonly string[];
  hostIds: readonly string[];
  serverAttachmentId?: string | null;
  computerEnvironmentId?: string | null;
  skillSelection?: {
    skillIds: string[];
    versionPins?: { skillId: string; versionId: string }[];
  } | null;
  customized: boolean;
}): string {
  return [
    input.composeMode ? "compose" : "castles",
    ...[...input.environmentIds].sort(),
    ...[...input.hostIds].sort(),
    input.serverAttachmentId ?? "",
    input.computerEnvironmentId ?? "",
    `skills:${(input.skillSelection?.skillIds ?? []).join(",")}`,
    // EXACT-VERSION PINS. Pinning a selected skill to a different revision
    // changes nothing about `skillIds`, so without this the key would compare
    // equal and the flow would reuse journeys created against the OLD revision
    // — running the revision the user just pinned away from, which is the exact
    // mistake pinning exists to prevent. Sorted by skill: which revision each
    // skill is held at is the identity, not the order the picker wrote them in.
    `skillVersions:${[...(input.skillSelection?.versionPins ?? [])]
      .map((pin) => `${pin.skillId}@${pin.versionId}`)
      .sort()
      .join(",")}`,
    input.customized ? "custom" : "seeded",
  ].join("|");
}

/** Ids a retry must reuse so the backend replays rows instead of doubling them. */
export type NewSwarmLaunchIdentity = {
  /** Saved before anything is created: every row's key and the launch's derive from it. */
  flowId: string | null;
  swarmId: string | null;
  /**
   * The swarm run the server launch replied with, so a reload shows its
   * progress. Null until it replied, and in drafts written before it existed.
   */
  swarmRunId: string | null;
  /** Part of the launch's key; see `newSwarmLaunchKey`. 0 when absent. */
  launchAttempt?: number;
  targets: LaunchTarget[] | null;
  /** `environmentSelectionKey` those targets were created for. */
  environmentKey: string | null;
};

export type NewSwarmFlowDraft = {
  step: NewSwarmFlowStep;
  /** The Describe step's Swarm name field. */
  name: string;
  /**
   * Whether the user typed in the name field.
   *
   * Persisted rather than derived: the field is PREFILLED, so "differs from the
   * suggestion" is the only way to tell an edit from an untouched form — and
   * after a remount the restored name IS the starting value, which made an
   * edited name look untouched and got its draft cleared.
   */
  nameEdited: boolean;
  description: string;
  targetState: EnvironmentComposerState;
  /** An initialized target can be empty when the user clears the selections. */
  targetInitialized?: boolean;
  resolvedEnvironmentIds: string[] | null;
  resolvedEnvironments: ProjectEnvironmentView[] | null;
  createdEnvOverlay: ProjectEnvironmentView[];
  pushIntensity: SwarmPushIntensity;
  /** Iterations per goal, keyed by proposed persona key. */
  iterationsByPersona: Record<string, number>;
  mcpTraffic?: { rate: string; backoff: boolean };
  reusedIds: string[];
  proposed: ProposedPersona[];
  launchedRuns: SwarmLaunchedRun[];
  /**
   * The launch request was still waiting for the server. Its answer died with
   * the page, so a reload asks for Start swarm again, which replays the launch
   * by its key.
   */
  launching?: boolean;
  /** `launchedRunLabelsRef` as entries — a Map is not JSON. */
  runLabels: [string, string][];
  /**
   * When the in-flight generation started, or null. A generation cannot be
   * resumed (the request died with the unmounted component), so this is kept
   * only so the restored flow can SAY that instead of silently showing an empty
   * Describe step.
   */
  generatingSince: number | null;
  /**
   * Name of an attachment still being read, or null. Same reason as
   * `generatingSince`: the read dies with the unmounted component, so the
   * restored Describe step says so instead of silently missing the file.
   * Optional so drafts written before it existed still restore.
   */
  attachingFile?: string | null;
  launch: NewSwarmLaunchIdentity;
};

type StoredDraft = {
  version: number;
  savedAt: number;
  projectId: string;
  userId?: string;
  draft: NewSwarmFlowDraft;
};

type SwarmDescribeSetup = Pick<
  NewSwarmFlowDraft,
  "description" | "targetState" | "reusedIds"
>;

const FLOW_STEPS: NewSwarmFlowStep[] = ["describe", "confirm", "running"];
const INTENSITIES: SwarmPushIntensity[] = ["quick", "standard", "launch"];

/**
 * Per-persona iterations, dropping anything the counter could not produce.
 *
 * Clamped rather than rejected: a stored number outside the backend's range
 * would fail the launch, and throwing the whole draft away over it would
 * lose a slate the user paid a model call for.
 */
function parseIterations(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const parsed: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (typeof count !== "number" || !Number.isFinite(count)) continue;
    parsed[key] = Math.min(
      MAX_SWARM_ITERATIONS,
      Math.max(MIN_SWARM_ITERATIONS, Math.round(count)),
    );
  }
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isLabelEntries(value: unknown): value is [string, string][] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string",
    )
  );
}

/**
 * Structural checks on the fields whose shape the flow WRITES from — a proposal
 * missing its keys would create a nameless persona, and a target missing its
 * journeyId would launch nothing. Everything else is read back as-is: this is
 * our own same-tab write behind a version, not untrusted input.
 */
function isProposedPersonaArray(value: unknown): value is ProposedPersona[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.key === "string" &&
        typeof entry.name === "string" &&
        typeof entry.role === "string" &&
        typeof entry.avatarShape === "number" &&
        typeof entry.avatarPalette === "number" &&
        Array.isArray(entry.journeys) &&
        entry.journeys.every(
          (journey) =>
            isRecord(journey) &&
            typeof journey.key === "string" &&
            typeof journey.goal === "string",
        ),
    )
  );
}

function isLaunchedRunArray(value: unknown): value is SwarmLaunchedRun[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.runId === "string" &&
        typeof entry.journeyId === "string" &&
        typeof entry.personaId === "string" &&
        typeof entry.label === "string",
    )
  );
}

function isLaunchTargetArray(value: unknown): value is LaunchTarget[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.journeyId === "string" &&
        typeof entry.label === "string" &&
        typeof entry.personaId === "string",
    )
  );
}

function isComposerState(value: unknown): value is EnvironmentComposerState {
  if (!isRecord(value)) return false;
  if (!isStringArray(value.environmentIds)) return false;
  if (typeof value.customized !== "boolean") return false;
  const stack = value.stack;
  return isRecord(stack) && isStringArray(stack.hostIds);
}

/**
 * Fill in a model selection the stored draft predates.
 *
 * The shape is tolerated rather than required, like `name` above — a draft
 * written before the model slot existed is still resumable, and its stack is
 * exactly what a client-defaults selection means. A draft written before
 * targets were keyed by `comparisonKey` (parallel `explicitModelIds` +
 * `explicitModelSelections`) is read into `explicitTargets`. Normalizing on
 * the way out keeps every reader working on a complete stack.
 */
function withModelSelection(
  state: EnvironmentComposerState,
): EnvironmentComposerState {
  const selection = parseStoredModelSelection(
    (state.stack as { modelSelection?: unknown }).modelSelection,
  );
  return {
    ...state,
    stack: {
      ...state.stack,
      modelSelection: selection ?? emptyModelSelection(),
    },
  };
}

function isEnvironmentArray(value: unknown): value is ProjectEnvironmentView[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) => isRecord(entry) && typeof entry.environmentId === "string",
    )
  );
}

/** The fields every draft has; the swarm run id and the attempt came later. */
function isLaunchIdentity(
  value: unknown,
): value is Omit<NewSwarmLaunchIdentity, "swarmRunId" | "launchAttempt"> & {
  swarmRunId?: unknown;
  launchAttempt?: unknown;
} {
  if (!isRecord(value)) return false;
  const nullableString = (field: unknown) =>
    field === null || typeof field === "string";
  return (
    nullableString(value.flowId) &&
    nullableString(value.swarmId) &&
    nullableString(value.environmentKey) &&
    (value.targets === null || isLaunchTargetArray(value.targets))
  );
}

function parseDraft(value: unknown): NewSwarmFlowDraft | null {
  if (!isRecord(value)) return null;
  const step = value.step;
  const intensity = value.pushIntensity;
  if (
    typeof step !== "string" ||
    !FLOW_STEPS.includes(step as NewSwarmFlowStep)
  ) {
    return null;
  }
  if (
    typeof intensity !== "string" ||
    !INTENSITIES.includes(intensity as SwarmPushIntensity)
  ) {
    return null;
  }
  if (typeof value.description !== "string") return null;
  // Tolerated rather than required: a draft written by a build before the Swarm
  // name field existed is still resumable, and rejecting it would throw away a
  // generated slate the user paid a model call for. The flow falls back to the
  // suggested name for an empty string.
  const name = typeof value.name === "string" ? value.name : "";
  // Tolerated like `name`: a draft written before this field existed is still
  // resumable, and its other fields are what made it resumable anyway.
  const nameEdited = value.nameEdited === true;
  // Tolerated like `name`: a draft written before the iterations control
  // existed still resumes, with every persona at the default count.
  const iterationsByPersona = parseIterations(value.iterationsByPersona);
  const mcpTraffic = isRecord(value.mcpTraffic) &&
    typeof value.mcpTraffic.rate === "string" &&
    typeof value.mcpTraffic.backoff === "boolean"
    ? { rate: value.mcpTraffic.rate, backoff: value.mcpTraffic.backoff }
    : undefined;
  if (!isComposerState(value.targetState)) return null;
  if (
    value.resolvedEnvironmentIds !== null &&
    !isStringArray(value.resolvedEnvironmentIds)
  ) {
    return null;
  }
  if (
    value.resolvedEnvironments !== null &&
    !isEnvironmentArray(value.resolvedEnvironments)
  ) {
    return null;
  }
  if (!isEnvironmentArray(value.createdEnvOverlay)) return null;
  if (!isStringArray(value.reusedIds)) return null;
  if (!isProposedPersonaArray(value.proposed)) return null;
  if (!isLaunchedRunArray(value.launchedRuns)) return null;
  if (!isLabelEntries(value.runLabels)) return null;
  if (
    value.generatingSince !== null &&
    typeof value.generatingSince !== "number"
  ) {
    return null;
  }
  if (!isLaunchIdentity(value.launch)) return null;
  const reusedIds = value.reusedIds;
  const proposed = value.proposed;

  return {
    step: step as NewSwarmFlowStep,
    name,
    nameEdited,
    description: value.description,
    targetState: withModelSelection(value.targetState),
    ...(typeof value.targetInitialized === "boolean"
      ? { targetInitialized: value.targetInitialized }
      : {}),
    resolvedEnvironmentIds: value.resolvedEnvironmentIds,
    resolvedEnvironments: value.resolvedEnvironments,
    createdEnvOverlay: value.createdEnvOverlay,
    pushIntensity: intensity as SwarmPushIntensity,
    iterationsByPersona,
    ...(mcpTraffic ? { mcpTraffic } : {}),
    reusedIds: value.reusedIds,
    proposed: value.proposed,
    launchedRuns: value.launchedRuns,
    ...(typeof value.launching === "boolean" ? { launching: value.launching } : {}),
    runLabels: value.runLabels,
    generatingSince: value.generatingSince,
    attachingFile:
      typeof value.attachingFile === "string" ? value.attachingFile : null,
    launch: {
      ...value.launch,
      swarmRunId:
        typeof value.launch.swarmRunId === "string"
          ? value.launch.swarmRunId
          : null,
      launchAttempt:
        typeof value.launch.launchAttempt === "number"
          ? value.launch.launchAttempt
          : 0,
      targets: value.launch.targets?.map((target) => {
        if (target.iterationsKey !== undefined) return target;
        if (reusedIds.includes(target.personaId))
          return { ...target, iterationsKey: target.personaId };
        const matches = proposed.filter((persona) =>
          persona.name === target.personaName && persona.role === target.personaRole,
        );
        return matches.length === 1
          ? { ...target, iterationsKey: matches[0]!.key }
          : target;
      }) ?? null,
    },
  };
}

export function saveNewSwarmFlowDraft(
  projectId: string,
  draft: NewSwarmFlowDraft,
  userId?: string,
): void {
  const key = projectId.trim();
  if (!key) return;
  const stored: StoredDraft = {
    version: DRAFT_VERSION,
    savedAt: Date.now(),
    projectId: key,
    userId,
    draft,
  };
  writeStoredSwarmSetup("sessionStorage", STORAGE_KEY, stored);
}

function writeStoredSwarmSetup(
  storage: "sessionStorage" | "localStorage",
  key: string,
  value: StoredDraft | SwarmDescribeSetup,
): void {
  try {
    window[storage].setItem(key, JSON.stringify(value));
  } catch {
    // If browser storage is blocked or full, the flow continues in memory.
  }
}

/**
 * The stored draft for this project, or null when there is nothing resumable —
 * absent, another project's, a different version, too old, or unparseable.
 * Nothing is deleted on read: a remount that reads the draft must still find it
 * after ITS remount.
 */
export function readNewSwarmFlowDraft(
  projectId: string | null | undefined,
  userId?: string,
): NewSwarmFlowDraft | null {
  const key = projectId?.trim();
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.version !== DRAFT_VERSION) return null;
    if (parsed.projectId !== key) return null;
    if (parsed.userId !== undefined && parsed.userId !== userId) return null;
    if (
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > DRAFT_MAX_AGE_MS
    ) {
      return null;
    }
    return parseDraft(parsed.draft);
  } catch {
    return null;
  }
}

function lastSetupKey(projectId: string, userId: string): string {
  return `${LAST_SETUP_STORAGE_KEY}:${JSON.stringify([userId, projectId])}`;
}

export function readLastSwarmDescribeSetup(
  projectId: string,
  userId: string | undefined,
): SwarmDescribeSetup | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(lastSetupKey(projectId, userId));
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (
      !isRecord(stored) ||
      typeof stored.description !== "string" ||
      !isComposerState(stored.targetState) ||
      !isStringArray(stored.reusedIds)
    ) {
      return null;
    }
    return {
      description: stored.description,
      targetState: withModelSelection(stored.targetState),
      reusedIds: stored.reusedIds,
    };
  } catch {
    return null;
  }
}

export function saveLastSwarmDescribeSetup(
  projectId: string,
  userId: string | undefined,
  setup: SwarmDescribeSetup,
): void {
  if (!userId) return;
  writeStoredSwarmSetup("localStorage", lastSetupKey(projectId, userId), setup);
}

export function restoreLastSwarmTarget(
  state: EnvironmentComposerState,
  environments: readonly ProjectEnvironmentView[],
  hosts: ReadonlyArray<{ hostId: string }>,
  serverAttachments: ReadonlyArray<{ _id: string }>,
): EnvironmentComposerState {
  const savedRows = state.environmentIds.flatMap((id) => {
    const environment = environments.find(
      (row) =>
        row.environmentId === id && !row.archivedAt && isNamedEnvironment(row),
    );
    return environment ? [environment] : [];
  });
  if (!state.customized && savedRows.length > 0) {
    return composerStateFromEnvironments(savedRows, {
      skillsEnabled: true,
      computersEnabled: true,
      modelsEnabled: true,
    });
  }

  const { stack } = state;
  return {
    ...state,
    environmentIds: savedRows.map((row) => row.environmentId),
    customized: state.customized || savedRows.length === 0,
    stack: {
      ...stack,
      hostIds: stack.hostIds.filter((id) =>
        hosts.some((host) => host.hostId === id),
      ),
      serverAttachmentId: serverAttachments.some(
        (group) => group._id === stack.serverAttachmentId,
      )
        ? stack.serverAttachmentId
        : null,
    },
  };
}

/** Drop the draft. Called when the user LEAVES the flow, never on a remount. */
export function clearNewSwarmFlowDraft(
  projectId: string,
  userId: string | undefined,
): void {
  if (!userId || !readNewSwarmFlowDraft(projectId, userId)) return;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do — a draft we can't delete is bounded by `savedAt` anyway.
  }
}
