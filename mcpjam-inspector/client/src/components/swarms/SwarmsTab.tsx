/**
 * Project-scoped Swarms surface (redesign): Persona → Journey → Run.
 *
 * Replaces the old host-anchored `ScenariosTab product="swarm"`. Personas and
 * journeys live at the project level; a journey targets one-or-more hosts and,
 * when run, fans out one single-host session per (host × sessionsPerTarget).
 *
 * Top-level views (ViewModeSelector) on `/swarms`. Overview is the landing tab;
 * a deep link naming a session or a run overrides it, because those name a place:
 *   - Overview — Swarm Runs list; row click opens `/swarms/:swarmId`
 *   - Personas — persona sidebar, journey cards, run matrix / live stream
 *   - Sessions — flat chatSessions browser with top-bar persona filter
 *     (`listSessionsByPersona` + shared ShareUsageThreadList/Detail)
 *
 * `/swarms/:swarmId` renders a dedicated Swarm Run detail (Insights / Sessions
 * scoped to that wave) instead of the list header. Per-wave Insights owns the
 * session-flow Sankey; there is no project-wide Insights tab.
 *

 * Consumes the project-scoped backend: personas:*, journeys:*, journeyRuns:*.
 *
 * ## Agent bridge (v1 scope)
 *
 * This is the surface component that calls `useSurfaceAgentBridge` for the
 * `swarms` tool group (create persona, open journey form, launch run). Two
 * scoping decisions, both grounded in the actual UI:
 *
 * - **Promote-to-eval is OUT of v1.** The promotable session is lazily
 *   paginated inside `RunSessionsView` (per expanded run) and there is no
 *   top-level "selected session"; an agent tool couldn't resolve one without a
 *   large lift of run/session state that would diverge the snapshot from the
 *   multi-card view. The human uses the in-view "Save as test case" button.
 * - **Host CRUD is OUT of v1.** Journeys attach existing project hosts; create
 *   / edit / delete hosts live on Connect. The snapshot still surfaces host
 *   TARGETS (names) via the journey→hosts mapping.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Plus, Sparkles } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { FieldError } from "@mcpjam/design-system/field-error";
import { HistoryAccessNotice } from "@/components/billing/HistoryAccessNotice";
import { Sheet, SheetContent, SheetTitle } from "@mcpjam/design-system/sheet";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import { toast } from "@/lib/toast";
import { convexErrMessage } from "@/lib/convex-error";
import { isNamedEnvironment } from "@/lib/environment-label";
import { cn } from "@/lib/utils";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useSwarmDefaultTarget } from "@/components/swarms/use-swarm-default-target";
import {
  inheritedGoalTarget,
  type GoalWithTarget,
} from "@/components/swarms/inherited-goal-target";
import { newGoalErrorMessage } from "./new-goal-server-setup";
import { SwarmPersonaWorkspace, type SwarmPersona as Persona } from "./swarm-persona-workspace";
import { SwarmPersonaGoals } from "./swarm-persona-goals";
import { SwarmPersonaConversations } from "./swarm-persona-conversations";
import { GOAL_MAX_CHARS, textLimitError } from "./swarm-text-limits";
import {
  launchJourneyRun,
  LaunchJourneyRunError,
  launchSwarmRun,
  LaunchSwarmRunError,
  SWARM_QUERIES,
  DEFAULT_PAGE_SIZE,
  type JourneyRun,
  type GoalScoreRollup,
  type JourneySessionRow,
  type PersonaTrackRecord,
  type SwarmLaunchReply,
} from "@/lib/swarm-api";
import {
  useCreateProjectEnvironment,
  type ProjectEnvironmentView,
} from "@/hooks/useProjectEnvironments";
import { shouldQueryProjectId } from "@/hooks/useProjects";
// The badge + wide-shape guard live in the shared session-quality module so
// surfaces rendered inside this subtree can use them without an import cycle.
// Re-exported here because the goal-score unit test imports from `../SwarmsTab`.
export {
  SessionGoalScoreBadge,
  toSessionGoalScore,
} from "@/components/shared/session-quality/session-goal-score-badge";
import { ShareUsageThreadDetail } from "@/components/connection/share-usage/ShareUsageThreadDetail";
import { RunScorecardSection } from "@/components/swarms/run-scorecard";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import {
  buildSwarmPath,
  parseSwarmSessionParams,
  routePaths,
  swarmsCreatePath,
  useAppNavigate,
} from "@/lib/app-navigation";
import { SwarmsSessionsPanel } from "@/components/swarms/SwarmsSessionsPanel";
import { SwarmOverviewPanel } from "@/components/swarms/swarm-overview-workspace";
import { useResumeRequests } from "./use-resume-swarm-launch";
import { RepairableSwarmRunDetail } from "./swarm-rerun-repair";
import type { SwarmRerunRequest } from "./swarm-run-detail";
import {
  SwarmLiveStreamPane,
  SwarmSessionsMatrix,
} from "@/components/swarms/journey-run-results";
import { findAttemptForSelection } from "@/components/swarms/swarm-targets";
import {
  RunSessionsProvider,
  useRunSessionsContext,
} from "@/components/swarms/run-sessions-context";
import { GenerateSwarmDialog } from "@/components/swarms/GenerateSwarmDialog";
import { NewSwarmCreateFlow } from "@/components/swarms/new-swarm-create-flow";
import {
  formatJourneyRelativeTime,
  journeyRunDisplayStatus,
  runStatusChipClass,
  runSummaryLine,
} from "@/components/swarms/journey-run-format";
import {
  SwarmsTabHeader,
  type SwarmViewMode,
} from "@/components/swarms/swarms-tab-header";
import { useSurfaceAgentBridge } from "@/lib/webmcp/use-surface-agent-bridge";
import { createInspectorCommandClientError } from "@/lib/inspector-command-handlers";
import type {
  CreatePersonaInspectorCommand,
  LaunchSwarmRunInspectorCommand,
  OpenJourneyFormInspectorCommand,
} from "@/shared/inspector-command.js";

// Cap the agent snapshot's list sizes — a redacted STATE overview, never a
// data dump. Personas/journeys are usually few; the cap just bounds the
// pathological case.
const AGENT_SNAPSHOT_MAX_PERSONAS = 30;

const AGENT_SNAPSHOT_MAX_JOURNEYS = 30;

const SWARM_VIEW_OPTIONS = [
  { value: "overview" as const, label: "Overview" },
  { value: "journeys" as const, label: "Personas" },
  { value: "sessions" as const, label: "Sessions" },
] as const;

const linkedRunQuery = makeFunctionReference<"query", { runId: string }, (JourneyRun & { journeyRefId: string }) | null>(
  SWARM_QUERIES.getJourneyRun,
);
const linkedGoalQuery = makeFunctionReference<
  "query", { projectId: string; journeyRefId: string },
  Journey | null
>(SWARM_QUERIES.getJourney);

type Journey = {
  _id: string;
  personaRefId: string;
  name?: string;
  goal: string;
  hostIds: string[];
  /** Standalone server group shared across all hosts at launch (suite-like). */
  serverAttachmentId?: string | null;
  /** Env-based fan-out (Project Environments). Non-empty ⇒ env-based. */
  environmentIds?: string[] | null;
  config: { sessionsPerTarget: number; maxTurns: number };
  /** Per-journey goal-completion judge config (shared envelope with suites). */
  judgeConfig?: GoalJudgeConfig;
};
type HostItem = {
  hostId: string;
  name: string;
  // Enriched by `hosts:listHosts` (additive) — powers the journey host chips.
  hostStyle?: string | null;
  modelId?: string;
  serverCount?: number;
  hasComputer?: boolean;
  ownerScope?: { type: string } | null;
};

interface SwarmsTabProps {
  organizationId?: string;
  projectId: string | null;
  isAuthenticated: boolean;
  /**
   * When set (from `/swarms/:swarmId`), render the Swarm Run detail instead of
   * the list header + view modes. Optional so unit tests can mount without a
   * router.
   */
  swarmId?: string | null;
  /**
   * When true (from `/swarms/new`), render the full-page create flow. A route
   * rather than in-page state so the flow is linkable and the browser back
   * button leaves it — the same durable-path shape User Testing uses.
   */
  createFlow?: boolean;
}

// ── hooks ─────────────────────────────────────────────────────────────────
function usePersonas(projectId: string | null) {
  return useQuery(
    SWARM_QUERIES.listPersonas as any,
    projectId ? ({ projectId } as any) : "skip",
  ) as Persona[] | undefined;
}
function useJourneys(personaRefId: string | null) {
  return useQuery(
    SWARM_QUERIES.listJourneysByPersona as any,
    personaRefId ? ({ personaRefId } as any) : "skip",
  ) as Journey[] | undefined;
}
function useProjectHosts(projectId: string | null) {
  return useQuery(
    SWARM_QUERIES.listHosts as any,
    projectId ? ({ projectId } as any) : "skip",
  ) as HostItem[] | undefined;
}
/**
 * Live project environments for swarm create/generate (environments-only).
 *
 * NOTE this is a RAW `useQuery`, deliberately not `useProjectEnvironments` —
 * it predates that hook's auth/db-ready gate and feeds four consumers here. It
 * is therefore the one list site an `includeAdhoc` option on the hook cannot
 * protect, so the NAMED-only filter is applied explicitly below. Everything
 * this feeds — the castle picker, the journey environments popover — offers
 * environments a human chose to name; ad-hoc rows would flood them.
 *
 * The backend's own named-only default already covers this, and the filter is
 * redundant with it on purpose: the two protect different failure modes.
 */
function useProjectEnvironmentsList(projectId: string | null) {
  const rows = useQuery(
    SWARM_QUERIES.listEnvironments as any,
    // `shouldQueryProjectId` (not a bare truthiness check): a local/placeholder
    // or UUID project id during a project transition would 500 the Convex arg
    // validator, so skip until the id is a real queryable project.
    shouldQueryProjectId(projectId) ? ({ projectId } as any) : "skip",
  ) as ProjectEnvironmentView[] | undefined;
  return useMemo(
    () => (rows === undefined ? undefined : rows.filter(isNamedEnvironment)),
    [rows],
  );
}
function usePersonaTrackRecord(personaRefId: string | null) {
  return useQuery(
    SWARM_QUERIES.personaTrackRecord as any,
    personaRefId ? ({ personaRefId } as any) : "skip",
  ) as PersonaTrackRecord | undefined;
}

/**
 * Owns the `listRunningPersonaRefIds` subscription in isolation so a missing
 * backend deploy (unknown query) cannot white-screen Swarms — the parent
 * wraps this in `ErrorBoundary` and keeps an empty running set on failure.
 */
function RunningPersonasSubscriber({
  projectId,
  onChange,
}: {
  projectId: string | null;
  onChange: (ids: string[]) => void;
}) {
  const ids = useQuery(
    SWARM_QUERIES.listRunningPersonaRefIds as any,
    projectId ? ({ projectId } as any) : "skip",
  ) as string[] | undefined;

  useEffect(() => {
    onChange(ids ?? []);
  }, [ids, onChange]);

  return null;
}

export function SwarmsTab({
  projectId,
  organizationId,
  isAuthenticated,
  swarmId: swarmIdProp = null,
  createFlow = false,
}: SwarmsTabProps) {
  // Don't subscribe to project-scoped Convex reads until auth is ready — a
  // signed-out/loading mount with a persisted project would otherwise surface
  // authorization errors instead of holding the screen.
  const resumeRequests = useResumeRequests();
  const effectiveProjectId = isAuthenticated ? projectId : null;
  const navigate = useAppNavigate();
  const [overviewRunId, setOverviewRunId] = useState<string>();
  const swarmId = swarmIdProp?.trim() ? swarmIdProp : null;
  const personas = usePersonas(effectiveProjectId);
  const hosts = useProjectHosts(effectiveProjectId);
  const environments = useProjectEnvironmentsList(effectiveProjectId);
  const [runningPersonaIds, setRunningPersonaIds] = useState<string[]>([]);
  const runningSet = useMemo(
    () => new Set(runningPersonaIds),
    [runningPersonaIds],
  );
  const onRunningPersonasChange = useCallback((ids: string[]) => {
    setRunningPersonaIds(ids);
  }, []);
  // Restore a copied session deep-link (`/swarms?persona=&run=&host=&session=`).
  // Parse ONCE on mount so later user navigation isn't clobbered by the URL.
  const deepLink = useMemo(
    () => parseSwarmSessionParams(window.location.search),
    [],
  );
  // Session deep-links open the flat Sessions browser; a run-only link needs
  // the Journeys matrix / live stream, so it lands there. Everything else
  // starts on the Overview.
  const [viewMode, setViewMode] = useState<SwarmViewMode>(() => {
    if (deepLink.threadId) return "sessions";
    if (deepLink.runId || deepLink.personaRefId) return "journeys";
    // `?view=` is how leaving the create flow names its landing view, so a
    // reload of that URL lands in the same place.
    const requested = new URLSearchParams(window.location.search).get("view");
    if (requested === "sessions" || requested === "journeys") return requested;
    return "overview";
  });
  const [selectedPersonaId, setSelectedPersonaId] = useState<string | null>(
    () => deepLink.personaRefId ?? null,
  );
  // Sessions-tab persona filter — independent of the Personas-tab selection:
  // that tab auto-selects a persona to land on, which must not narrow the flat
  // Sessions browser away from its all-project default. Session deep-links
  // still restore their persona filter.
  const [sessionsPersonaFilter, setSessionsPersonaFilter] = useState<
    string | null
  >(() => (deepLink.threadId ? (deepLink.personaRefId ?? null) : null));
  const handleOpenSwarm = useCallback(
    (id: string) => {
      navigate(buildSwarmPath(id));
    },
    [navigate],
  );
  const journeys = useJourneys(selectedPersonaId);
  // Lifted for the agent snapshot (one subscription).

  const createPersona = useMutation("personas:createPersona" as any);
  const updatePersona = useMutation("personas:updatePersona" as any);
  const deletePersona = useMutation("personas:deletePersona" as any);
  const createJourney = useMutation("journeys:createJourney" as any);
  /** Authoring container written once per New-swarm run (see `swarms.ts`). */
  const createSwarm = useMutation("swarms:createSwarm" as any);
  const updateJourney = useMutation("journeys:updateJourney" as any);
  const createEnvironment = useCreateProjectEnvironment();
  const hostNameById = useCallback(
    (hostId: string) =>
      hosts?.find((host) => host.hostId === hostId)?.name ?? hostId.slice(0, 8),
    [hosts],
  );

  // The create flow is route-driven (`createFlow`), not state.
  // Human labels for the runs the create flow just launched, so the sessions
  // view groups them under "Persona · Journey" instead of a run id suffix.
  // Empty for every run this session didn't launch — those keep the id label.
  const [swarmRunLabels, setSwarmRunLabels] = useState<Map<string, string>>(
    () => new Map(),
  );

  // AI generation ("Generate persona" / "Generate journeys"). Both write real
  // The New Swarm flow has its own route. This dialog generates personas or goals.
  const [generateMode, setGenerateMode] = useState<
    "persona" | "journeys" | null
  >(null);

  const savePersonaField = useCallback(
    async (
      personaRefId: string,
      patch: {
        name?: string;
        role?: string;
        notes?: string;
        avatarShape?: number;
        avatarPalette?: number;
      },
    ) => {
      try {
        await updatePersona({ personaRefId, ...patch } as any);
      } catch (error) {
        toast.error(
          convexErrMessage(error, "Couldn't update this persona. Try again."),
        );
        throw error;
      }
    },
    [updatePersona],
  );

  const selectedPersona = useMemo(
    () => personas?.find((p) => p._id === selectedPersonaId) ?? null,
    [personas, selectedPersonaId],
  );

  // Always land on someone — pick the first list entry when none is selected or
  // the current id no longer exists (deleted / stale deep link).
  //
  // Deliberately NOT gated on `viewMode`. It used to be, back when Personas was
  // the landing tab and the gate was a no-op; with Overview landing instead, a
  // gate would leave `selectedPersonaId` null on a fresh visit — and the agent
  // bridge's `ui_launch_goal_run` resolves journeys through `selectedPersona`,
  // so it would answer "Select a persona first" for journeys the user can see
  // listed in front of them. The Sessions tab is unaffected either way: its
  // persona filter is separate state (`sessionsPersonaFilter`) precisely so
  // this auto-select cannot narrow the flat browser.
  useEffect(() => {
    if (personas === undefined || personas.length === 0) return;
    const currentValid =
      selectedPersonaId !== null &&
      personas.some((p) => p._id === selectedPersonaId);
    if (!currentValid) {
      setSelectedPersonaId(personas[0]._id);
    }
  }, [personas, selectedPersonaId]);
  // Gate on the VALIDATED persona, not the raw URL-derived id: a copied
  // /swarms?persona=... deep link opened while signed out (or with a stale id)
  // must not subscribe getPersonaTrackRecord before the allowed persona list
  // has loaded and matched — that surfaces backend authorization errors.
  const trackRecord = usePersonaTrackRecord(
    selectedPersona ? selectedPersonaId : null,
  );

  // New-journey form, lifted so `ui_open_journey_form` can open it (the
  // prefill-over-commit posture — a journey targets hosts + sets fan-out
  // config, so the human finishes and submits it).
  const [journeyForm, setJourneyForm] = useState<{
    id: number;
    personaId: string;
    goalSeed: string;
  }>();
  const journeyFormId = useRef(0);
  const activeJourneyForm =
    journeyForm?.personaId === selectedPersona?._id ? journeyForm : undefined;
  const selectPersona = useCallback((id: string) => {
    setSelectedPersonaId(id);
    setJourneyForm(undefined);
  }, []);
  const openJourneyForm = (personaId: string, goalSeed = "") => {
    const next = { id: ++journeyFormId.current, personaId, goalSeed };
    setJourneyForm((current) =>
      current?.personaId === personaId && current.goalSeed === goalSeed
        ? current
        : next,
    );
  };
  const [personaTab, setPersonaTab] = useState("configuration");
  const [creatingPersona, setCreatingPersona] = useState(false);
  const [personaAutoEditId, setPersonaAutoEditId] = useState<string | null>(
    null,
  );

  const handleCreatePersona = useCallback(async () => {
    if (!projectId || creatingPersona) return;
    setCreatingPersona(true);
    try {
      const row = await createPersona({
        projectId,
        name: "New persona",
        role: "Role",
      } as any);
      setPersonaAutoEditId(row._id);
      setPersonaTab("configuration");
      selectPersona(row._id);
    } catch (error) {
      toast.error(
        convexErrMessage(error, "Couldn't create a persona. Try again."),
      );
    } finally {
      setCreatingPersona(false);
    }
  }, [projectId, creatingPersona, createPersona, selectPersona]);

  const [runLinkId, setRunLinkId] = useState(deepLink.threadId ? undefined : deepLink.runId);
  const linkedRun = useQuery(
    linkedRunQuery,
    effectiveProjectId && viewMode === "journeys" && runLinkId
      ? { runId: runLinkId }
      : "skip",
  );
  const detailJourney = useQuery(
    linkedGoalQuery,
    effectiveProjectId && linkedRun
      ? { projectId: effectiveProjectId, journeyRefId: linkedRun.journeyRefId }
      : "skip",
  );

  // ── Agent bridge ──────────────────────────────────────────────────────────
  // The swarms tool group + this screen's command handlers and snapshot. Lives
  // HERE in the surface component (SwarmsTab owns personas/journeys and the
  // launch path and shares no state hook with another surface). Handlers reuse
  // the EXACT callbacks the buttons use: the createPersona mutation, the
  // new-journey form, and the launchJourneyRun REST path (with the same
  // per-launch idempotency key).
  const agentOperable = isAuthenticated && Boolean(projectId);
  const requireAgentOperable = () => {
    if (!agentOperable) {
      throw createInspectorCommandClientError(
        "unsupported_in_mode",
        "Swarms is locked here — sign in and select a project before using the swarm tools.",
      );
    }
  };

  // One idempotency key per (journey) launch, retained verbatim after ANY
  // unsuccessful response and reused on retry so a network retry can't spawn a
  // duplicate run (the backend dedupes the reused key). Cleared only after a
  // confirmed 2xx. Each launch is a wave of one, so the backend gives its run
  // a swarm run id.
  const launchKeysRef = useRef<Map<string, string>>(new Map());
  const launchingRef = useRef<Set<string>>(new Set());

  const launchJourney = useCallback(
    async (
      journeyId: string,
    ): Promise<
      { status: "launched"; runId?: string } | { status: "already_launching" }
    > => {
      if (!projectId) {
        throw new LaunchJourneyRunError(0, "No project is selected.");
      }
      if (launchingRef.current.has(journeyId)) {
        return { status: "already_launching" };
      }
      const launchKey =
        launchKeysRef.current.get(journeyId) ?? crypto.randomUUID();
      launchKeysRef.current.set(journeyId, launchKey);
      launchingRef.current.add(journeyId);
      try {
        const result = await launchJourneyRun({
          journeyId,
          projectId,
          launchKey,
        });
        launchKeysRef.current.delete(journeyId); // confirmed 2xx
        return { status: "launched", runId: result.runId };
      } finally {
        // Retain the key on failure (handled by the thrown error reaching the
        // caller); only clear the in-flight marker.
        launchingRef.current.delete(journeyId);
      }
    },
    [projectId],
  );

  // One key per Run again request, kept after any failure and reused on the
  // next click, so a retry replays the launch the server recorded rather than
  // starting a second one. Keyed by what is relaunched, so another swarm run's
  // Run again never inherits it.
  const runAgainKeysRef = useRef<Map<string, string>>(new Map());

  // Run again is one call: the server launches every goal of the swarm run,
  // replies once the first has started and launches the rest itself.
  const handleRunAgainFromDetail = useCallback(
    async ({ swarmRunId, journeyRefIds }: SwarmRerunRequest) => {
      if (!projectId) throw new Error("Choose a project before running again.");
      const keyId = swarmRunId ?? journeyRefIds.join(" ");
      const idempotencyKey =
        runAgainKeysRef.current.get(keyId) ?? crypto.randomUUID();
      runAgainKeysRef.current.set(keyId, idempotencyKey);
      let reply: SwarmLaunchReply;
      try {
        reply = await launchSwarmRun({
          projectId,
          idempotencyKey,
          // A swarm run from before swarm run ids has none to name, so its
          // goals are sent instead.
          ...(swarmRunId
            ? { swarmRun: swarmRunId }
            : { goals: journeyRefIds.map((goalId) => ({ goalId })) }),
        });
      } catch (err) {
        // A launch that ended with nothing started has nothing to replay.
        if (
          err instanceof LaunchSwarmRunError &&
          err.launch?.state === "failed"
        ) {
          runAgainKeysRef.current.delete(keyId);
        }
        // The limit dialog owns this failure and carries its own copy.
        if (err instanceof LaunchJourneyRunError && err.limitDialogRaised) {
          return { cancelled: true };
        }
        throw err;
      }
      runAgainKeysRef.current.delete(keyId);
      // A replay of a launch that started nothing answers with that launch.
      if (reply.launch.state === "failed") {
        throw new Error(
          reply.launch.goals.find((goal) => goal.error)?.error?.message ??
            "None of this swarm run's goals could start. Check the goals, then run again.",
        );
      }
      return {
        swarmRunGroupId: reply.swarmRunId,
        goals: reply.launch.goals.length,
      };
    },
    [projectId],
  );
  // Exact (case-insensitive) resolution against the loaded lists — unknown or
  // ambiguous → invalid_request, never a fuzzy guess.
  const resolvePersona = (raw: unknown): Persona => {
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw createInspectorCommandClientError(
        "invalid_request",
        "Missing required 'persona' string (a persona name or id).",
      );
    }
    const wanted = raw.trim();
    const wantedLower = wanted.toLowerCase();
    const matches = (personas ?? []).filter(
      (p) => p._id === wanted || p.name.toLowerCase() === wantedLower,
    );
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) {
      throw createInspectorCommandClientError(
        "invalid_request",
        `No persona matches "${wanted}". Use a persona name or id from this screen (list them with ui_snapshot_app).`,
      );
    }
    throw createInspectorCommandClientError(
      "invalid_request",
      `${matches.length} personas match "${wanted}" — pass the persona id instead (ids are in ui_snapshot_app).`,
    );
  };

  const resolveJourney = (raw: unknown): Journey => {
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw createInspectorCommandClientError(
        "invalid_request",
        "Missing required 'journey' string (goal text or goal id).",
      );
    }
    if (!selectedPersona) {
      throw createInspectorCommandClientError(
        "invalid_request",
        "Select a persona first — goals are listed per persona (see ui_snapshot_app).",
      );
    }
    const wanted = raw.trim();
    const wantedLower = wanted.toLowerCase();
    const matches = (journeys ?? []).filter(
      (j) =>
        j._id === wanted ||
        j.goal.toLowerCase() === wantedLower ||
        (j.name ?? "").toLowerCase() === wantedLower,
    );
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) {
      throw createInspectorCommandClientError(
        "invalid_request",
        `No goal matches "${wanted}" for persona "${selectedPersona.name}". Use a goal text or id from this screen; if the goal belongs to another persona, select that persona first.`,
      );
    }
    throw createInspectorCommandClientError(
      "invalid_request",
      `${matches.length} goals match "${wanted}" — pass the goal id instead (ids are in ui_snapshot_app).`,
    );
  };

  const hostTargetName = (id: string) =>
    hosts?.find((h) => h.hostId === id)?.name ?? id.slice(0, 8);

  useSurfaceAgentBridge({
    surfaceId: "swarms",
    handlers: {
      createPersona: async (command) => {
        requireAgentOperable();
        const pid = projectId;
        if (!pid) {
          throw createInspectorCommandClientError(
            "unsupported_in_mode",
            "No project is selected.",
          );
        }
        const { payload } = command as CreatePersonaInspectorCommand;
        const name =
          typeof payload?.name === "string" ? payload.name.trim() : "";
        const role =
          typeof payload?.role === "string" ? payload.role.trim() : "";
        if (!name) {
          throw createInspectorCommandClientError(
            "invalid_request",
            "Missing required 'name' string.",
          );
        }
        if (!role) {
          throw createInspectorCommandClientError(
            "invalid_request",
            "Missing required 'role' string.",
          );
        }
        if (payload?.notes !== undefined && typeof payload.notes !== "string") {
          throw createInspectorCommandClientError(
            "invalid_request",
            "'notes' must be a string when provided.",
          );
        }
        const notes =
          typeof payload?.notes === "string" ? payload.notes.trim() : "";
        // The SAME mutation the New-persona dialog calls; select the new row
        // just as the dialog's onCreate does.
        const row = await createPersona({
          projectId: pid,
          name,
          role,
          notes,
        } as any);
        selectPersona(row._id);
        return {
          status: "persona_created",
          personaId: row._id,
          name,
          note: "The persona is now selected; add a goal with ui_open_journey_form.",
        };
      },
      openJourneyForm: async (command) => {
        requireAgentOperable();
        const { payload } = command as OpenJourneyFormInspectorCommand;
        let persona = selectedPersona;
        if (payload?.persona !== undefined) {
          persona = resolvePersona(payload.persona);
          setSelectedPersonaId(persona._id);
        }
        if (!persona) {
          throw createInspectorCommandClientError(
            "invalid_request",
            "Select or name a persona first — a goal belongs to a persona.",
          );
        }
        if (payload?.goal !== undefined && typeof payload.goal !== "string") {
          throw createInspectorCommandClientError(
            "invalid_request",
            "'goal' must be a string when provided.",
          );
        }
        const goal =
          typeof payload?.goal === "string" ? payload.goal.trim() : "";
        setPersonaTab("configuration");
        openJourneyForm(persona._id, goal);
        return {
          status: "form_opened",
          personaId: persona._id,
          ...(goal ? { prefilledGoal: goal } : {}),
          note: "The user picks environments and fan-out config and submits — no goal is created yet.",
        };
      },
      launchSwarmRun: async (command) => {
        requireAgentOperable();
        const pid = projectId;
        if (!pid) {
          throw createInspectorCommandClientError(
            "unsupported_in_mode",
            "No project is selected.",
          );
        }
        const { payload } = command as LaunchSwarmRunInspectorCommand;
        const journey = resolveJourney(payload.journey);
        const jid = journey._id;
        void pid; // presence already validated above
        try {
          const result = await launchJourney(jid);
          if (result.status === "already_launching") {
            throw createInspectorCommandClientError(
              "execution_failed",
              "This goal is already launching — wait for it to start.",
            );
          }
          return {
            status: "run_requested",
            journeyId: jid,
            runId: result.runId,
            note: "The run fans out in the background; observe it with ui_snapshot_app.",
          };
        } catch (e) {
          if (e instanceof LaunchJourneyRunError) {
            if (e.status === 402) {
              throw createInspectorCommandClientError(
                "execution_failed",
                `Cannot launch this goal run: ${e.message} Launching spends the organization's swarm quota, which is exhausted — do not retry until it resets or billing is updated.`,
              );
            }
            throw createInspectorCommandClientError(
              "execution_failed",
              `Could not launch the goal run: ${e.message}`,
            );
          }
          throw e; // already an InspectorCommandClientError (e.g. already_launching)
        }
      },
    },
    // Redacted STATE, not payloads: persona/journey names + ids, host target
    // NAMES, and aggregate counters/scores only — no transcripts, no tokens,
    // no PII. Per-run session rows stay in the lazily-paginated per-run view.
    snapshot: () => {
      if (!agentOperable) {
        return {
          gated: true,
          reason: "Sign in and select a project to use Swarms.",
        };
      }
      return {
        selectedPersona: selectedPersona
          ? {
              id: selectedPersona._id,
              name: selectedPersona.name,
              role: selectedPersona.role,
            }
          : null,
        personaCount: personas?.length ?? 0,
        personas: (personas ?? [])
          .slice(0, AGENT_SNAPSHOT_MAX_PERSONAS)
          .map((p) => ({ id: p._id, name: p.name, role: p.role })),
        journeys: (journeys ?? [])
          .slice(0, AGENT_SNAPSHOT_MAX_JOURNEYS)
          .map((j) => ({
            id: j._id,
            goal: j.goal,
            name: j.name ?? null,
            hostTargets: j.hostIds.map(hostTargetName),
            sessionsPerTarget: j.config.sessionsPerTarget,
            maxTurns: j.config.maxTurns,
          })),
        trackRecord:
          trackRecord && trackRecord.sessionCount > 0
            ? {
                runCount: trackRecord.runCount,
                sessionCount: trackRecord.sessionCount,
                goalScore: trackRecord.goalScore
                  ? {
                      gradedCount: trackRecord.goalScore.gradedCount,
                      passedCount: trackRecord.goalScore.passedCount,
                      avgScore: trackRecord.goalScore.avgScore,
                    }
                  : null,
              }
            : null,
      };
    },
  });

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Select a project to manage swarms.
      </div>
    );
  }

  if (createFlow && projectId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ErrorBoundary fallback={null}>
          <RunningPersonasSubscriber
            projectId={effectiveProjectId}
            onChange={onRunningPersonasChange}
          />
        </ErrorBoundary>
        <NewSwarmCreateFlow
          key={projectId}
          organizationId={organizationId}
          projectId={projectId}
          environments={environments}
          hostNameById={hostNameById}
          createEnvironment={createEnvironment}
          personas={personas}
          onCreateSwarm={async (draft) => {
            const row = await createSwarm({ projectId, ...draft } as any);
            return row._id as string;
          }}
          onCreatePersona={async (draft) => {
            const row = await createPersona({
              projectId,
              source: "generated",
              ...draft,
            } as any);
            return row._id as string;
          }}
          onCreateJourney={async (personaRefId, draft) => {
            const row = await createJourney({
              projectId,
              personaRefId,
              ...draft,
            } as any);
            return row._id as string;
          }}
          onUpdateJourney={async (journeyRefId, patch) => {
            // Spread the patch as-is: every field is optional and an OMITTED
            // field must stay omitted on the wire. `updateJourney` treats
            // `null` as "clear", so sending an explicit undefined-turned-null
            // judgeConfig would wipe the journey's own judge.
            await updateJourney({ journeyRefId, ...patch } as any);
          }}
          onCancel={() => navigate(routePaths.swarms)}
          onDone={(runLabels, swarmRunGroupId) => {
            // Labels are component state and `/swarms/new` → `/swarms/:id`
            // swaps sibling routes without remounting this component, so
            // they survive. Findings is the swarm page's default tab — the
            // run keeps going after this leave.
            setSwarmRunLabels(runLabels);
            if (swarmRunGroupId) {
              navigate(buildSwarmPath(swarmRunGroupId));
              return;
            }
            setViewMode("sessions");
            navigate(`${routePaths.swarms}?view=sessions`);
          }}
          onOpenSession={({ sessionId, swarmRunGroupId, runLabels }) => {
            setSwarmRunLabels(runLabels);
            if (swarmRunGroupId) {
              // Live-pane "open this completed session" — the wave's own
              // page, on the session the viewer picked, showing the transcript
              // rather than Findings (Findings is `onDone` / Open findings). It
              // is a real URL, so this leave is reversible — and the run keeps
              // streaming into that page while the user reads.
              navigate(
                buildSwarmPath(swarmRunGroupId, {
                  tab: "sessions",
                  session: sessionId,
                }),
              );
              return;
            }
            setViewMode("sessions");
            navigate(`${routePaths.swarms}?view=sessions`);
          }}
          // Raw, NOT `savePersonaField`: that helper toasts and rethrows for
          // the Personas library, where its toast is the only error surface.
          // Confirm owns the message for its own panel, so routing through it
          // would show the same error twice.
          onSaveExistingPersona={async (personaRefId, patch) => {
            await updatePersona({ personaRefId, ...patch } as any);
          }}
        />
      </div>
    );
  }

  if (swarmId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ErrorBoundary fallback={null}>
          <RunningPersonasSubscriber
            projectId={effectiveProjectId}
            onChange={onRunningPersonasChange}
          />
        </ErrorBoundary>
        <RepairableSwarmRunDetail
          resumeRequests={resumeRequests}
          organizationId={organizationId}
          // Remount per wave. Every piece of state in here is about the wave
          // being looked at — the persona filter, the stop confirmation, and
          // `stoppedHere` above all. Without a key, "Run again" → "View run"
          // swaps `swarmId` on the SAME instance, and the new wave inherits
          // the old one's "you stopped this", so a wave that later completes
          // reads Stopped.
          key={swarmId}
          swarmId={swarmId}
          projectId={effectiveProjectId}
          personas={personas ?? []}
          hosts={hosts ?? []}
          onRunAgain={handleRunAgainFromDetail}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ErrorBoundary fallback={null}>
        <RunningPersonasSubscriber
          projectId={effectiveProjectId}
          onChange={onRunningPersonasChange}
        />
      </ErrorBoundary>
      <SwarmsTabHeader
        projectId={effectiveProjectId}
        viewMode={viewMode}
        viewOptions={SWARM_VIEW_OPTIONS}
        onViewModeChange={(mode) => {
          setViewMode(mode);
          if (mode === "journeys") setPersonaTab("configuration");
        }}
        creatingSwarm={creatingPersona}
        // Same condition the body uses to choose the empty hero, so the header
        // and the body can never disagree about whether this project has
        // anything in it.
        showCreate={personas !== undefined && personas.length > 0}
        onNewSwarm={() => navigate(swarmsCreatePath)}
      />
      <HistoryAccessNotice
        organizationId={organizationId}
        surface="swarms"
        className="mx-6 mt-3 shrink-0"
      />
      <div className="flex min-h-0 flex-1">
        {viewMode === "overview" ? (
          <main className="min-w-0 flex-1 overflow-hidden">
            <SwarmOverviewPanel
              projectId={effectiveProjectId}
              hosts={hosts}
              personas={personas}
              selectedId={overviewRunId}
              onSelectRun={setOverviewRunId}
              onNewSwarm={() => navigate(swarmsCreatePath)}
              onOpenSwarm={handleOpenSwarm}
            />
          </main>
        ) : viewMode === "journeys" ? (
          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {personas === undefined || (personas.length > 0 && !selectedPersona) ? (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Loading personas…</div>
            ) : selectedPersona ? (
              <SwarmPersonaWorkspace
                persona={selectedPersona}
                personas={personas}
                running={runningSet.has(selectedPersona._id)}
                autoEditName={personaAutoEditId === selectedPersona._id}
                creating={creatingPersona}
                tab={personaTab}
                onTabChange={setPersonaTab}
                onSelect={selectPersona}
                onCreate={() => void handleCreatePersona()}
                onGenerate={() => setGenerateMode("persona")}
                onSave={(patch) => updatePersona({ personaRefId: selectedPersona._id, ...patch })}
                onSaveLook={(patch) => savePersonaField(selectedPersona._id, patch)}
                onDelete={async () => {
                  const index = personas.indexOf(selectedPersona);
                  const next = personas[index + 1] ?? personas[index - 1];
                  await deletePersona({ personaRefId: selectedPersona._id });
                  setSelectedPersonaId((id) => id === selectedPersona._id ? (next?._id ?? null) : id);
                }}
                goals={
                  <section className="rounded-lg border border-border bg-background p-4 dark:bg-muted/45">
                  <div
                    className={cn(
                      "mb-3",
                      activeJourneyForm
                        ? "space-y-2"
                        : "flex items-center justify-between",
                    )}
                  >
                    <h3 className="text-base font-semibold">Goals</h3>
                    {activeJourneyForm ? null : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ml-auto mr-1.5"
                        aria-label="Generate goals with AI"
                        onClick={() => setGenerateMode("journeys")}
                      >
                        <Sparkles className="mr-1 size-3" />
                        Generate
                      </Button>
                    )}
                    <NewJourneyButton
                      key={activeJourneyForm?.id}
                      projectId={projectId}
                      environments={environments}
                      hosts={hosts ?? []}
                      siblingGoals={journeys}
                      open={Boolean(activeJourneyForm)}
                      onOpenChange={(open) => {
                        if (open) {
                          openJourneyForm(selectedPersona._id);
                        } else {
                          // A save can finish after the user opens a different draft.
                          setJourneyForm((current) =>
                            current === activeJourneyForm ? undefined : current,
                          );
                        }
                      }}
                      goalSeed={activeJourneyForm?.goalSeed ?? ""}
                      onCreate={async (draft) => {
                        const { environmentIds, ...target } = draft;
                        await createJourney({
                          projectId,
                          personaRefId: selectedPersona._id,
                          ...target,
                          ...(environmentIds.length
                            ? { environmentIds }
                            : {}),
                        } as any);
                      }}
                    />
                  </div>
                    {journeys ? (
                      <SwarmPersonaGoals
                        journeys={journeys}
                        onSave={(journeyRefId, goal) => updateJourney({ journeyRefId, goal })}
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">Loading goals…</p>
                    )}
                  </section>
                }
                conversations={
                  <SwarmPersonaConversations
                    key={selectedPersona._id}
                    personaRefId={selectedPersona._id}
                    personaName={selectedPersona.name}
                    journeys={journeys ?? []}
                    hosts={hosts ?? []}
                  />
                }
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3">
                <h2 className="text-sm font-semibold">No saved personas yet</h2>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setGenerateMode("persona")}><Sparkles /> Generate persona</Button>
                  <Button disabled={creatingPersona} onClick={() => void handleCreatePersona()}><Plus /> New persona</Button>
                </div>
              </div>
            )}
            {linkedRun && detailJourney && (
              <Sheet open onOpenChange={(open) => { if (!open) setRunLinkId(undefined); }}>
                <SheetContent className="gap-0 p-0 sm:max-w-3xl" aria-describedby={undefined}>
                  <SheetTitle className="sr-only">{detailJourney.goal}</SheetTitle>
                  <RunSessionsProvider
                    runId={linkedRun._id}
                    runSnapshot={linkedRun}
                    journeyRefId={linkedRun.journeyRefId}
                    organizationId={organizationId}
                    hosts={hosts ?? []}
                    sessionsPerTarget={detailJourney.config.sessionsPerTarget}
                  >
                    <RunDetailPanel journey={detailJourney} />
                  </RunSessionsProvider>
                </SheetContent>
              </Sheet>
            )}
          </main>
        ) : (
          <main className="min-w-0 flex-1 overflow-hidden">
            <SwarmsSessionsPanel
              projectId={projectId}
              personas={personas ?? []}
              hosts={hosts ?? []}
              personaRefId={sessionsPersonaFilter}
              onPersonaRefIdChange={setSessionsPersonaFilter}
              initialThreadId={deepLink.threadId}
              runLabels={swarmRunLabels}
            />
          </main>
        )}
      </div>
      {generateMode ? (
        <GenerateSwarmDialog
          mode={generateMode}
          open
          onOpenChange={(o) => {
            if (!o) setGenerateMode(null);
          }}
          projectId={projectId}
          environments={environments}
          personaCount={personas?.length}
          hosts={hosts ?? []}
          {...(selectedPersona
            ? {
                persona: {
                  _id: selectedPersona._id,
                  name: selectedPersona.name,
                  role: selectedPersona.role,
                  notes: selectedPersona.notes,
                },
              }
            : {})}
          onCreatePersona={async (draft) => {
            const row = await createPersona({
              projectId,
              source: "generated",
              ...draft,
            } as any);
            return row._id as string;
          }}
          onCreateJourney={async (personaRefId, draft) => {
            await createJourney({
              projectId,
              personaRefId,
              ...draft,
            } as any);
          }}
          onPersonaCreated={selectPersona}
        />
      ) : null}
    </div>
  );
}

// ── run detail (right panel): header + sessions matrix + live stream ─────────
function RunDetailPanel({
  journey,
}: {
  journey: Journey;
}) {
  const runSessions = useRunSessionsContext();
  if (!runSessions) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading run…
      </div>
    );
  }

  const { run } = runSessions;
  const clientCount = run.hostSummaries.length || journey.hostIds.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border/40 px-4 py-3 pr-12">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
            <span>{runSessions.runLabel}</span>
            <span
              className={cn(
                "rounded-full px-1.5 py-px text-[10px] font-medium capitalize",
                runStatusChipClass(journeyRunDisplayStatus(run)),
              )}
            >
              {journeyRunDisplayStatus(run).replace(/_/g, " ")}
            </span>
            <span className="min-w-0 truncate font-normal text-muted-foreground">
              {journey.goal}
            </span>
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            <span>
              {clientCount} client{clientCount === 1 ? "" : "s"} ×{" "}
              {journey.config.sessionsPerTarget} session
              {journey.config.sessionsPerTarget === 1 ? "" : "s"}
            </span>
            <span aria-hidden>·</span>
            <span>{runSummaryLine(run)}</span>
            <span aria-hidden>·</span>
            <span>launched {formatJourneyRelativeTime(run.createdAt)}</span>
          </p>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <RunSessionsView
          runId={run._id}
          goalScoreSummary={run.goalScoreSummary}
        />
      </div>
    </div>
  );
}

function RunSessionsView({
  runId: scorecardRunId,
  goalScoreSummary,
}: {
  runId: string;
  goalScoreSummary?: GoalScoreRollup;
}) {
  const runSessions = useRunSessionsContext();
  const [detailSession, setDetailSession] = useState<JourneySessionRow | null>(
    null,
  );

  if (!runSessions) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading sessions…
      </div>
    );
  }

  const {
    run,
    runId,
    runStatus,
    sessionsStatus,
    loadMoreSessions,
    stream,
    matrixSelection,
    selectedConvex,
    fallbackTrace,
    autoFollowing,
  } = runSessions;
  // The pane resolves its own outcome and needs the execution-plane row to do
  // it: a session the provider refused can still read `completed` on its
  // `chatSessions` lifecycle.
  const selectedAttempt = matrixSelection
    ? findAttemptForSelection(run.attempts, matrixSelection)
    : null;

  useEffect(() => {
    setDetailSession(null);
  }, [matrixSelection?.chatSessionId]);

  return (
    <div className="flex flex-col gap-3 p-4">
      {stream.connected || stream.error || sessionsStatus === "CanLoadMore" ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] text-muted-foreground">
            {stream.connected ? "live" : null}
            {stream.error ? `stream error: ${stream.error}` : null}
          </p>
          {sessionsStatus === "CanLoadMore" ? (
            <button
              type="button"
              className="text-[11px] font-medium text-primary hover:underline"
              onClick={() => loadMoreSessions(DEFAULT_PAGE_SIZE)}
            >
              Load more sessions
            </button>
          ) : null}
        </div>
      ) : null}

      <RunScorecardSection
        runId={scorecardRunId}
        goalScoreSummary={goalScoreSummary}
      />

      <SwarmSessionsMatrix
        runId={runId}
        targets={runSessions.targets}
        sessionsPerTarget={runSessions.sessionsPerTarget}
        sessions={runSessions.sessions}
        attempts={run.attempts}
        hostSummaries={runSessions.hostSummaries}
        stream={stream}
        runStatus={String(runStatus)}
        selection={matrixSelection}
        onSelect={runSessions.onMatrixSelect}
      />

      <div className="flex min-h-[24rem] flex-1 flex-col">
        <SwarmLiveStreamPane
          selection={matrixSelection}
          stream={stream}
          convexSession={selectedConvex}
          attempt={selectedAttempt}
          fallbackTrace={fallbackTrace}
          runStatus={String(runStatus)}
          onOpenCompleted={(session) => setDetailSession(session)}
          fillHeight
          autoFollowing={autoFollowing}
        />
      </div>

      {detailSession ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-muted-foreground">
              Session detail
            </p>
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:underline"
              onClick={() => setDetailSession(null)}
            >
              Close
            </button>
          </div>
          <div className="h-[420px] overflow-hidden rounded-lg border">
            <ShareUsageThreadDetail
              threadId={detailSession.id}
              shareTarget={{
                projectId: detailSession.projectId,
                resourceType: "swarm session",
                resourceName: `${detailSession.visitorDisplayName ?? detailSession.personaLabel ?? "Swarm"} session`,
                path: buildSwarmPath(runId, {
                  tab: "sessions",
                  session: detailSession.id,
                }),
              }}
              hideInternalScreenshotCalls
              promote={
                detailSession.projectId
                  ? {
                      projectId: detailSession.projectId,
                      // Swarms route is member-gated (canViewSwarms).
                      canPromote: true,
                    }
                  : undefined
              }
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}


function NewJourneyButton({
  projectId,
  environments,
  onCreate,
  open,
  onOpenChange,
  goalSeed,
  hosts,
  siblingGoals,
}: {
  projectId: string;
  /** Live project environments — `undefined` while loading, `[]` when none. */
  environments: ProjectEnvironmentView[] | undefined;
  /** Project clients, for the default target. */
  hosts: ReadonlyArray<{ hostId: string }>;
  /** This persona's existing goals; the new one runs where they do. */
  siblingGoals: GoalWithTarget[] | undefined;
  onCreate: (draft: {
    goal: string;
    hostIds: string[];
    /** Ordered fan-out; compat hostIds ride alongside. */
    environmentIds: string[];
    serverAttachmentId?: string;
    config: { sessionsPerTarget: number; maxTurns: number };
  }) => Promise<void>;
  // Controlled by SwarmsTab so `ui_open_journey_form` can open + prefill it.
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Goal to seed each time the form opens ("" for a manual open). */
  goalSeed: string;
}) {
  if (!open) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onOpenChange(true)}
      >
        <Plus className="mr-1 size-3" />
        New goal
      </Button>
    );
  }
  return (
    <NewJourneyForm
      projectId={projectId}
      environments={environments}
      hosts={hosts}
      siblingGoals={siblingGoals}
      onCreate={onCreate}
      onOpenChange={onOpenChange}
      goalSeed={goalSeed}
    />
  );
}

/** Mounted only while open, so a closed form costs no target resolution. */
function NewJourneyForm({
  projectId,
  environments,
  hosts,
  siblingGoals,
  onCreate,
  onOpenChange,
  goalSeed,
}: {
  projectId: string;
  environments: ProjectEnvironmentView[] | undefined;
  hosts: ReadonlyArray<{ hostId: string }>;
  siblingGoals: GoalWithTarget[] | undefined;
  onCreate: (draft: {
    goal: string;
    hostIds: string[];
    environmentIds: string[];
    serverAttachmentId?: string;
    config: { sessionsPerTarget: number; maxTurns: number };
  }) => Promise<void>;
  onOpenChange: (open: boolean) => void;
  goalSeed: string;
}) {
  const [goal, setGoal] = useState(goalSeed);
  const limitError = textLimitError(goal, GOAL_MAX_CHARS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const goalsLoading = siblingGoals === undefined;
  const target = useSwarmDefaultTarget({
    projectId,
    active: true,
    environments,
    hosts,
  });
  const inherited = inheritedGoalTarget(siblingGoals);

  return (
    <div
      className={cn(
        "w-full rounded-xl border border-border/50 bg-card/50 p-3 shadow-sm",
        "ring-1 ring-black/[0.03] dark:ring-white/[0.06]",
      )}
    >
      <div className="mb-2.5 flex flex-col gap-1">
        <Label htmlFor="swarm-journey-goal" className="text-xs">
          Goal
        </Label>
        <Textarea
          id="swarm-journey-goal"
          placeholder="What this persona is trying to accomplish"
          value={goal}
          onChange={(e) => {
            setGoal(e.target.value);
            setError(null);
          }}
          rows={2}
          aria-invalid={limitError !== null}
          aria-describedby={limitError ? "swarm-journey-goal-error" : undefined}
          className="min-h-[56px] resize-none leading-relaxed"
        />
        <FieldError id="swarm-journey-goal-error">{limitError}</FieldError>
      </div>

      {error ? (
        <p
          role="alert"
          className="mb-2.5 rounded-md bg-destructive/10 px-2.5 py-2 text-xs leading-snug text-destructive"
        >
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!goal.trim() || limitError !== null || goalsLoading || saving}
          onClick={async () => {
            setSaving(true);
            setError(null);
            try {
              await onCreate({
                goal,
                ...(inherited
                  ? await target.resolveExisting(inherited)
                  : { hostIds: [], environmentIds: await target.resolve() }),
                config: { sessionsPerTarget: 1, maxTurns: 6 },
              });
              onOpenChange(false);
            } catch (err) {
              // Keep the form and its text: the goal is retried, not retyped.
              setError(newGoalErrorMessage(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          Create goal
        </Button>
      </div>
    </div>
  );
}
