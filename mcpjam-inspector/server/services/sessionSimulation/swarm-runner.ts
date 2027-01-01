import { assertNativeDiscovery } from "../../utils/harness/native-discovery.js";
import { resolveAgentLoop } from "../../utils/harness/agent-loop-dispatch.js";
import { resolveToolTaskSeam } from "../../utils/task-seam.js";
import { describeError, originOf, readTasksPolicy } from "@mcpjam/sdk";
import {
  DEFAULT_BROWSER_HOST_CAPABILITIES,
  resolveBrowserHostCapabilities,
  resolveBrowserWidgetSettings,
} from "../../utils/browser-host-capabilities.js";
import { sharedInterfaceEnabled } from "../../utils/shared-client-rollout.js";
import { harnessDisplayName } from "@/shared/harness-model-support";
import { orgKeyHarnessName } from "@/shared/org-key-surfaces";
import { modelResourcesPolicyFromMcpProfile } from "@/shared/mcp-resource-tools";
import { isWebClientRuntimeId } from "@/shared/web-clients";
import {
  createSwarmWebAccounts,
  type SwarmWebSession,
} from "../web-clients/swarm-web-accounts.js";
import { WebAccountUnavailableError } from "../web-clients/web-client-run.js";
import { appliedToolApproval } from "@/shared/tool-approval";
import type { LocalHarnessActor } from "../../utils/harness/local/acting-user.js";
import { isLocalHarnessVenue, prepareLocalHarnessRun, acquireLocalHarnessSlot, assertLocalHarnessCapabilities, localHarnessIdOf } from "../../utils/harness/local/run-resources.js";
import {
  isTransientSpendRefusal,
  humanizeSwarmAttemptError,
} from "../../../shared/swarm-attempt-error.js";
import type { SpendRefusal } from "./admission-retry.js";
import { prepareTargetGrounding } from "./target-grounding";
import {
  SETUP_PLATFORM_STOPPED_MESSAGE,
  SwarmSetupError,
  setupFailureMessage,
} from "./swarm-setup-turn";
import { HOSTED_STEP_MAX_OUTPUT_TOKENS } from "../hosted-step-limits";
import { isCreditExhaustion } from "../../../shared/credit-exhaustion.js";
import { composeAbortSignals } from "@mcpjam/sdk";
import { logger } from "../../utils/logger.js";
import { withDeadline } from "../../utils/run-supervisor/deadline.js";
import type {
  CreditRecovery,
  ResolvedExecutionBudgets,
} from "@mcpjam/sdk/contract";
import { swarmRunBudgets } from "./swarm-run-budgets.js";
import {
  buildSyntheticModelDefinition,
  resolveHostModelDefinition,
} from "../../utils/org-model-config.js";
import {
  backendModelSelection,
  ModelResolutionRefusalError,
  readStoredLegacySelection,
  readStoredModelSelection,
  wireModelIdForSelection,
} from "../../utils/model-resolution-local.js";
import {
  resolveEffectiveModelSettings,
  type EffectiveModelSettings,
} from "../../utils/model-selection-settings.js";
import type { ModelSelection } from "@mcpjam/sdk";
import type { ModelDefinition } from "@/shared/types";
import { swarmPreferenceBinding } from "./swarm-preferences.js";
import {
  captureAndPersistWidgetSnapshotsForSession,
  runSyntheticHostSession,
  type SimulationManagerFactory,
} from "./runner.js";
import {
  fetchPinnedSkill,
  finalizePendingAttempts,
  heartbeatJourneyRun,
  reportAttempt,
  swarmPersonaNextTurn,
  type PersonaSnapshot,
  type PinnedHostExecutionSpec,
  type PinnedSkillMeta,
  type SwarmAttemptStatus,
} from "../swarm-agent.js";
import { runSwarmChecks } from "../checks/run-swarm-checks.js";
import { createBrowserArtifactOutbox } from "../browser-artifact-outbox.js";
import { collectHostedRecordingBeforeRelease } from "../browserd/hosted-recording.js";
import {
  canProvisionSwarmSandboxes,
  provisionAttemptSandbox,
  sandboxIntentFor,
  targetWantsBash,
  targetWantsBrowser,
  targetWantsHarnessBox,
  type ProvisionedAttemptSandbox,
  type SandboxIntent,
} from "./swarm-sandbox.js";
import { checkHarnessRuntimeAvailable } from "../../utils/harness/harness-availability.js";
import { hostedBrowserAdvertisable } from "../../utils/computers/runtime-config.js";
import { hasSelectedMcpServersForAdmission } from "../evals/harness-admission.js";
import { readXaaEnterprisePolicy } from "@mcpjam/sdk";
import { resolvePinnedSkillCached } from "./pinned-skill-cache.js";
import {
  buildTargetSkillSource,
  type FetchedTargetSkill,
} from "./session-skills.js";
import type { PinnedSkillSource } from "../environments/turn-skills.js";
import { swarmAttemptChatSessionId } from "../../../shared/swarm-session-id.js";
import {
  accountLimitCode,
  humanizeSwarmAttemptErrorMessage,
  isAccountLimit,
  isBusyReservation,
  MAX_ATTEMPT_ERROR_CHARS,
  MCPJAM_LIMIT_PHRASES,
} from "../../../shared/swarm-attempt-error.js";
import {
  isStandingXaaFailure,
  xaaConnectFailureReasonOf,
} from "../../../shared/xaa-connect-failure.js";
import {
  sponsoredPlatformFailure,
  unstartedSponsoredStopMessage,
  type SponsoredPlatformFailure,
  type SwarmAttemptFunding,
  type SwarmSessionFunding,
} from "../../../shared/swarm-sponsorship.js";
import { JourneyRunStreamHub } from "./swarm-stream-hub.js";
import type {
  SwarmStreamEnvelope,
  SwarmStreamEvent,
  SwarmStreamPayload,
} from "../../../shared/swarm-stream-events.js";

/**
 * Swarm (journey-execution) multi-host fan-out runner — PR 3d.
 *
 * Generalizes the PR-3c single-host runner to a bounded host-worker pool over
 * `snapshot.hosts[]`. Each host runs its `sessionsPerTarget` synthetic
 * persona-driven sessions SEQUENTIALLY (one active session per host); at most
 * {@link MAX_CONCURRENT_HOSTS} hosts are active concurrently. The per-session
 * host-turn machinery is the shared {@link runSyntheticHostSession} core
 * (identical to scenario session-simulation); this file owns the swarm surface:
 * the claim→run→persist→terminal attempt ordering, the swarm persona driver,
 * swarm transcript attribution, an independent heartbeat, graceful shutdown
 * registration, and the two run-level short-circuits below.
 *
 * Failure isolation + short-circuits:
 *   - A normal session failure affects only that attempt; the host's other
 *     sessions and every other host continue.
 *   - A PROVIDER rate-limit (a 429 folded to `rate_limited`, message does NOT
 *     look like an org/spend cap) stops scheduling further sessions FOR THAT
 *     HOST and marks its remaining `pending` attempts `rate_limited`. Other
 *     hosts continue.
 *   - An ORG SPEND-CAP breach (message looks like an org/spend cap) stops
 *     scheduling ALL hosts, cancels in-flight turns, and finalizes the run's
 *     remaining pending attempts (`errorCode: "spend_cap_exceeded"`).
 *   - Abort (shutdown / user cancel) stops new scheduling and cancels in-flight
 *     turns AND the (now-cancellable) persona driver, so every in-flight session
 *     unwinds promptly and self-reports its own accurate terminal via the normal
 *     path. The run-level `finalizeRun` best-effort finalizes only the remaining
 *     never-claimed `pending` attempts (`errorCode: "runner_shutdown"`); the
 *     backend stale-run cron is the hard backstop.
 */

const HEARTBEAT_INTERVAL_MS = 5_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

/**
 * Deadline on the attempt-terminal artifact flush that carries a hosted
 * recording. Matches the session core's own terminal flush budget.
 *
 * `ConvexHttpClient.mutation` has no timeout of its own, and this one sits
 * inside the `finally` that must reach `releaseAttemptSandbox`: a hung attach
 * would hold a paid box open for as long as it hangs. Whatever does not land
 * stays unattached — the screenshots are still the record.
 */
const ATTEMPT_ARTIFACT_FLUSH_TIMEOUT_MS = 30_000;

/**
 * Resolve `work`, or give up at the deadline. The abandoned promise keeps
 * running (nothing here can cancel a Convex mutation) — it just stops holding
 * the release. Rejections are swallowed for the same reason: this is a
 * terminal path observing an outcome, never deciding one.
 */
async function withArtifactFlushDeadline(
  work: Promise<unknown>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ATTEMPT_ARTIFACT_FLUSH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/** Bounded target-worker pool: at most this many execution targets run
 * concurrently. A target is one `snapshot.hosts[]` entry — a legacy host OR a
 * project environment (two environments may share a host and still count as
 * two targets). */
export const MAX_CONCURRENT_TARGETS = 3;

/**
 * Tool-step cap for one persona turn, pinned by the swarm runner rather than
 * inherited from the engine's Playground default of 30.
 *
 * Every step of a turn resends every tool result the turn has produced, so
 * steps multiply context, wall clock and cost together. Measured on dev
 * (2026-09-17): persona turns against the MCPJam server reached 677k to 881k
 * tokens and 2 to 5 minutes each under the default, and then tripped the
 * 6-minute turn budget. Ten steps still lets a persona chain several tool
 * calls per turn while bounding the worst turn to roughly a third of that.
 * A journey-level knob is deliberately not added yet; this is the default.
 */
export const SWARM_PERSONA_TURN_MAX_STEPS = 10;
/** @deprecated Renamed {@link MAX_CONCURRENT_TARGETS} (targets ≠ hosts once
 * environments land). Kept for existing tests/imports. */
export const MAX_CONCURRENT_HOSTS = MAX_CONCURRENT_TARGETS;

/** Session-id identity for a pinned execution target (shared mint — D1).
 * `environmentId` comes from the FIRST-CLASS `environmentRef`; the opaque
 * `targetId` is never parsed. */
/**
 * The model a swarm target runs on. With a saved selection in the snapshot,
 * the selection decides the rail: `hosted` is marked hosted, and an explicit
 * `org` / `local` selection is marked `hosted: false` so it never matches the
 * hosted catalog first, executed with its provider-native id. A `local`
 * selection also names its provider. For bare ids, consult the project's
 * providers unless the snapshot pins hosted execution.
 *
 * An `org` selection's provider still comes from the id: the snapshot carries
 * the connection's row id, not its provider key, and mapping one to the other
 * is the backend resolver's job.
 */
export async function swarmTargetModelDefinition(
  target: Pick<
    PinnedHostExecutionSpec,
    "modelId" | "hosted" | "resolvedSelection"
  >,
  context?: { projectId: string; bearerToken: string },
): Promise<ModelDefinition> {
  const selection = readStoredModelSelection(target.resolvedSelection);
  if (!selection || selection.modelId !== target.modelId.trim()) {
    // A STORED legacy selection means "own key only": `hosted: false` keeps
    // the id off MCPJam credits however it looks. An unlabelled snapshot keeps
    // its pinned routing provenance exactly as before.
    const legacy = readStoredLegacySelection(target.resolvedSelection);
    const hosted = legacy?.modelId.trim() === target.modelId.trim()
      ? false
      : target.hosted;
    if (hosted) return buildSyntheticModelDefinition(target.modelId, { hosted });
    const definition = await resolveHostModelDefinition({
      modelId: target.modelId,
      projectId: context?.projectId,
      auth: { bearerToken: context?.bearerToken },
    });
    return hosted === false ? { ...definition, hosted } : definition;
  }
  const wireModelId = wireModelIdForSelection(selection);
  // Native deployment names need not identify their provider. Classify the saved canonical id.
  const definition = buildSyntheticModelDefinition(selection.modelId, {
    hosted: selection.source === "hosted",
  });
  const ref = selection.connectionRef;
  if (selection.source === "local" && ref?.kind === "localProvider") {
    return {
      ...definition,
      id: wireModelId,
      provider: ref.providerKey,
      ...(ref.customProviderName
        ? { customProviderName: ref.customProviderName }
        : {}),
    };
  }
  return { ...definition, id: wireModelId };
}

/**
 * The target's saved selection as the backend should see it: the same
 * selection {@link swarmTargetModelDefinition} routes by (valid and naming the
 * pinned model), put through `backendModelSelection()`, so a `hosted` or `org`
 * one is forwarded as the request body's `modelSelection` and a `local` one
 * never is. `undefined` for a legacy snapshot.
 */
/**
 * The reasoning effort the target's saved selection carries, when that
 * selection names the pinned model. Read from the STORED selection rather than
 * the backend-facing one, because a `local` selection is never forwarded yet
 * still asks for its effort: the harness gate must see it either way.
 */
export function swarmTargetReasoningEffort(
  target: Pick<PinnedHostExecutionSpec, "modelId" | "resolvedSelection">,
) {
  const selection = readStoredModelSelection(target.resolvedSelection);
  if (!selection || selection.modelId !== target.modelId.trim()) {
    return undefined;
  }
  return selection.settings?.reasoningEffort;
}

export function swarmTargetBackendSelection(
  target: Pick<PinnedHostExecutionSpec, "modelId" | "resolvedSelection">,
): ModelSelection | undefined {
  const selection = readStoredModelSelection(target.resolvedSelection);
  if (!selection || selection.modelId !== target.modelId.trim()) {
    return undefined;
  }
  return backendModelSelection(selection);
}

/**
 * The settings a swarm target runs with, resolved once per target:
 * the saved selection's settings over the host's defaults (a swarm has no
 * per-run override). Without a saved selection the host's temperature
 * applies exactly as before. The effort's rail is not known until the turn
 * resolves its runtime (an org connection is cloud or local at call time),
 * so it is checked there, by `resolveTurnRuntime`. Throws the refusal when a
 * saved setting cannot be honoured.
 */
export function swarmTargetSettings(
  target: Pick<
    PinnedHostExecutionSpec,
    "modelId" | "resolvedSelection" | "temperature"
  >,
  modelDefinition: ModelDefinition,
): EffectiveModelSettings {
  const selection = readStoredModelSelection(target.resolvedSelection);
  if (!selection || selection.modelId !== target.modelId.trim()) {
    return target.temperature !== undefined
      ? { temperature: target.temperature }
      : {};
  }
  const result = resolveEffectiveModelSettings({
    route: selection.source === "hosted" ? "hosted" : "org",
    modelDefinition,
    selection,
    host: { temperature: target.temperature },
  });
  if (!result.ok) throw new ModelResolutionRefusalError([result.refusal]);
  return result.settings;
}

function targetSessionIdentity(target: PinnedHostExecutionSpec): {
  hostId: string;
  environmentId?: string;
} {
  return {
    hostId: target.hostId,
    ...(target.environmentRef?.environmentId
      ? { environmentId: target.environmentRef.environmentId }
      : {}),
  };
}

/**
 * Builds a fresh, fully-connected manager scoped to one pinned host's
 * `serverIds`. Host-aware (unlike the scenario {@link SimulationManagerFactory})
 * so a single fan-out run can connect different servers per host.
 */
export type JourneyManagerFactory = (
  host: PinnedHostExecutionSpec,
  hooks?: {
    /** Called once the factory starts waiting on the host's MCP servers. */
    onConnecting?: (labels: string[]) => void;
    clientDriver?: Parameters<SimulationManagerFactory>[0];
  },
) => Promise<{
  manager: Awaited<ReturnType<SimulationManagerFactory>>["manager"];
  connectedServerIds: string[];
  connectedServerNames?: string[];
  dispose: () => Promise<void>;
}>;

export interface StartJourneyRunOptions {
  setupWrites?: boolean;
  swarmMcpTraffic?: { swarmRunId: string; requestsPerMinute?: number };
  goal?: string;
  runId: string;
  projectId: string;
  /** Every pinned host this run fans out across (`snapshot.hosts`). */
  hosts: PinnedHostExecutionSpec[];
  personaSnapshot: PersonaSnapshot;
  sessionsPerTarget: number;
  maxTurns: number;
  /**
   * True when the run's pinned snapshot carries a non-empty rubric. Only a
   * gate — the criteria themselves come back from the claim, so the graded
   * definition is always the backend's pinned copy.
   */
  hasRubric?: boolean;
  /**
   * Per-conversation funding from the create response (stable planned order).
   * Absent (an older backend, or a runner that advertised no sponsorship) means
   * every conversation is credit-funded, exactly as before. Only the backend
   * can mark a conversation sponsored; this list is how the runner learns it.
   */
  sessionFunding?: SwarmSessionFunding[];
  convexHttpUrl: string;
  /**
   * Resolves the launching member's bearer for `/journey-execution/*` calls.
   *
   * A THUNK, not a string, because a swarm run outlives its token. Delegated
   * JWTs (`sk_`, Slack, Discord callers) live ~2h; a wide fan-out can run
   * longer, and the captured-string version failed every remaining call the
   * moment it expired — claims, terminal reports, transcript persists — with
   * the run left looking half-finished. `getConvexBearerForDelegation`
   * caches and re-mints near expiry, so calling this repeatedly is cheap.
   *
   * Browser launches also exchange their verified identity for renewable,
   * organization-scoped delegation before creating the run. The browser
   * access token must not be captured for detached work.
   *
   * RESOLVED PER UNIT OF WORK — once per target, once per session attempt,
   * once per finalizer — not per outbound call. That bounds a run's staleness
   * to one session rather than the whole run, which is the property that
   * matters; threading an await through all ~35 call sites would buy noise.
   */
  getBearer: () => Promise<string>;
  localHarnessActor?: LocalHarnessActor;
  /**
   * The harnesses this wave declared to the backend as running locally. A
   * target runs locally exactly when its harness is in this set, so the venue
   * the runner uses is the venue the backend stamped. Absent (an older
   * caller): the machine-level check alone, as before.
   */
  localHarnessIds?: readonly string[];
  /** Builds a fresh connected manager scoped to one host's `serverIds`. */
  managerFactory: JourneyManagerFactory;
  /** Aborts the run mid-fan-out on inspector shutdown / user cancel. */
  abortSignal?: AbortSignal;
  /**
   * The run's FROZEN execution budgets, from its launch snapshot. Absent ⇒ a
   * backend that predates frozen swarm budgets: the platform defaults, sized
   * here for local sessions. Present ⇒ authoritative and never resized: the
   * backend already resolved and sized them when it froze them
   * ({@link swarmRunBudgets}).
   */
  budgets?: ResolvedExecutionBudgets;
}

interface RunningJourneyHandle {
  abort: () => void;
  /** Resolves when the run loop's `finally` has cleared the registry. */
  done: Promise<void>;
  /** Live SSE multiplex for this run (late-join buffer + subscribers). */
  hub: JourneyRunStreamHub;
}

const runningJourneyRuns = new Map<string, RunningJourneyHandle>();

export function getRunningJourneyRunCount(): number {
  return runningJourneyRuns.size;
}

/** Active run stream hub, if the runner is still in-process. */
export function getRunningJourneyStreamHub(
  runId: string,
): JourneyRunStreamHub | undefined {
  return runningJourneyRuns.get(runId)?.hub;
}

/**
 * Graceful shutdown: abort every active journey run and await each loop's
 * `finally` (which stops the heartbeat, cancels in-flight turns, and
 * best-effort finalizes remaining pending attempts) up to `timeoutMs`.
 */
export async function shutdownRunningJourneyRuns(
  timeoutMs: number = DEFAULT_SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  const handles = Array.from(runningJourneyRuns.values());
  for (const handle of handles) {
    handle.abort();
  }
  const timeoutPromise = new Promise<void>((resolve) =>
    setTimeout(resolve, timeoutMs),
  );
  await Promise.race([
    Promise.allSettled(handles.map((h) => h.done)),
    timeoutPromise,
  ]);
}

/**
 * Register the run for graceful shutdown, execute the fan-out loop, and clear
 * the registry on completion. Fire-and-forget from the route (via
 * `setImmediate`) — the HTTP 202 already returned.
 */
/**
 * Whether this target runs on the member's machine: a local launch (it has a
 * local actor), and the target's harness among those the launch declared —
 * the same set the backend stamped local.
 */
function runsLocally(
  opts: Pick<StartJourneyRunOptions, "localHarnessActor" | "localHarnessIds">,
  harness: string | undefined,
): boolean {
  if (!opts.localHarnessActor) return false;
  if (opts.localHarnessIds !== undefined) {
    return harness !== undefined && opts.localHarnessIds.includes(harness);
  }
  return isLocalHarnessVenue(harness, "unattended");
}

export async function startJourneyRun(
  opts: StartJourneyRunOptions,
): Promise<void> {
  const controller = new AbortController();
  const composed = composeAbortSignals([
    ...(opts.abortSignal ? [opts.abortSignal] : []),
    controller.signal,
  ]);
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const hub = new JourneyRunStreamHub();
  runningJourneyRuns.set(opts.runId, {
    abort: () => controller.abort(),
    done,
    hub,
  });
  try {
    await runJourneyFanOut({ ...opts, abortSignal: composed.signal, hub });
  } finally {
    // Terminal multiplex event before unregistering so late SSE clients see it.
    hub.emit({
      type: "run_complete",
      runId: opts.runId,
      hostId: "",
      chatSessionId: "",
      sessionIndex: -1,
    });
    composed.dispose();
    runningJourneyRuns.delete(opts.runId);
    resolveDone();
  }
}

/** Map a shared-core session outcome to the attempt terminal state + error.
 *
 * `errorReason` is the structured tag the thrown route error carried
 * (`details.reason` — e.g. an XAA failure classified by
 * `toXaaConnectFailure`). It becomes the attempt's `errorCode` in place of the
 * generic `session_failed`, which is what lets the run banner choose a tone:
 * a stale sign-in that needs re-running is not the same event as a session
 * that crashed, and only the producer still knows which one this was. */
function terminalForOutcome(
  outcome: "succeeded" | "failed" | "rate_limited",
  errorMessage: string | undefined,
  errorReason?: string,
  errorRefusal?: SpendRefusal,
): {
  status: SwarmAttemptStatus;
  errorCode?: string;
  errorMessage?: string;
  recovery?: CreditRecovery;
} {
  if (outcome === "succeeded") {
    return { status: "succeeded" };
  }
  // The thrown message is a `SwarmAgentError` envelope wrapping the provider's
  // JSON body — unreadable, and it embeds the deployment URL. The stored field
  // is specified as a human string that is never a raw provider payload, so
  // the humanizer runs HERE, at the producer, not at every render site.
  const info = errorMessage
    ? humanizeSwarmAttemptError(errorMessage)
    : undefined;
  const safeMessage = info?.message;
  // The humanized sentence keeps only the recovery's step, so the structured
  // step travels beside it and the run screen can card the refusal by it.
  const recovery = info?.recovery ? { recovery: info.recovery } : {};
  if (outcome === "rate_limited") {
    return {
      status: "rate_limited",
      // Keep MCPJam's own denial code (`user_rate_limit`, …) when the raw
      // message carries one. The humanized sentence has dropped it, and a bare
      // `rate_limited` reads to the run screen as the user's PROVIDER
      // throttling their key — naming Anthropic for MCPJam's daily limit. A
      // busy reservation is no provider's limit either, and carries its own
      // code for the same reason.
      errorCode:
        accountLimitCode(errorMessage) ??
        (isBusyReservation(errorRefusal?.code)
          ? "spending_reservation_busy"
          : "rate_limited"),
      ...(safeMessage ? { errorMessage: safeMessage } : {}),
      ...recovery,
    };
  }
  // A `failed` attempt legitimately has NO chatSessions row: the shared core
  // returns `outcome: "failed"` when it aborts before the first turn persisted
  // (persona endSession on turn 0, or an abort caught at the turn-loop guard),
  // in which case nothing was written. That's a consistent terminal — the
  // backend does not require a session row for a failed attempt (unlike a
  // `succeeded` terminal, which must carry the claim's chatSessionId).
  return {
    status: "failed",
    errorCode: errorReason ?? info?.code ?? "session_failed",
    ...(safeMessage ? { errorMessage: safeMessage } : {}),
    ...recovery,
  };
}

/**
 * Distinguish an ORG spend-cap breach from a PROVIDER rate-limit — across the
 * shared core's `rate_limited` bucket and the `failed` attempts whose message
 * carries an account denial code.
 * An account-wide limit is the org cap (WHOLE-RUN stop); a provider 429 on one
 * host's own key is a per-HOST stop. A missing message defaults to the narrower
 * per-host stop — never escalate to a whole-run halt on ambiguous signal.
 *
 * The backend's denial code decides it, via the shared {@link isAccountLimit}
 * the run screen also renders from. `runner.ts` concatenates that code into the
 * message ("<sentence> (<code>, HTTP <status>)"), and it is the only reliable
 * signal: no MCPJam limit sentence — "Daily credit limit reached.", "Daily
 * MCPJam model limit reached." — contains spend/cap/quota/budget wording.
 *
 * The prose check is kept as a second signal for a backend that words a cap
 * without a code. `cap`/`quota`/`budget`/`spend` stay word-anchored so
 * "capacity" / "recap" / "escape" — and "su`spend`ed", which is an account
 * SUSPENSION and not a cap — remain a per-host provider rate-limit.
 * `spend_budget_reached` still escalates: `isAccountLimit` matches its code.
 */
export function classifyRateLimit(
  message: string | undefined,
  hint?: SpendRefusal,
): "org_spend_cap" | "provider_rate_limit" | "transient_capacity" {
  const refusal = hint ?? humanizeSwarmAttemptError(message);
  // The message is the fallback for a hold that lost its structured reason: a
  // bare sentence would otherwise read as the user's provider throttling.
  if (isTransientSpendRefusal(refusal.code, refusal.refusalReason, message))
    return "transient_capacity";
  if (!message) return "provider_rate_limit";
  if (isCreditExhaustion(message)) return "org_spend_cap";
  if (isAccountLimit(message)) return "org_spend_cap";
  if (/\bspend\b|\bcap\b|\bquota\b|\bbudget\b/i.test(message)) {
    return "org_spend_cap";
  }
  return "provider_rate_limit";
}

/**
 * What the sessions a wait stops are stored as. A hold keeps the credit denial
 * its sentence quotes (`user_rate_limit`), which is how a stored row is read as
 * a hold. A busy reservation keeps its own code: beside its sentence
 * `user_rate_limit` reads as an empty wallet, and the run opens the credits
 * dialog and locks hosted models for a wallet that was never empty.
 */
function transientStop(
  message: string | undefined,
  hint?: SpendRefusal,
): { code: string; message: string } {
  const refusal = hint ?? humanizeSwarmAttemptError(message);
  return {
    code: isBusyReservation(refusal.code)
      ? "spending_reservation_busy"
      : "user_rate_limit",
    message: humanizeSwarmAttemptErrorMessage(message),
  };
}

/** Concise structured log — ids + status only; NEVER prompts/transcripts/keys. */
function logEvent(
  event: string,
  fields: Record<string, string | number | boolean | undefined>,
): void {
  logger.info(`[swarm.runner] ${event}`, fields);
}

function bindSessionEmit(
  hub: JourneyRunStreamHub,
  envelope: SwarmStreamEnvelope,
): (payload: SwarmStreamPayload) => void {
  return (payload) => {
    hub.emit({ ...envelope, ...payload } as SwarmStreamEvent);
  };
}

/**
 * WHAT this target needs the box FOR, in operator-facing words plus the
 * `toolId` the UI keys its notice on.
 *
 * Until phase 6 the answer was always `bash`, so the copy could hardcode
 * "shell". A harness-only target reached the same branches next, and a
 * BROWSER-only target after that — which the two-branch version described as
 * "the undefined harness", because it fell through to the harness arm with no
 * harness to name.
 *
 * Built from what the target ACTUALLY declares rather than from a first
 * matching branch, because the combinations are not exclusive: `bash` and
 * `browser` may coexist, and a harness can accompany either. A target that lost its box lost every one of them, so the
 * sentence names every one of them.
 *
 * The `toolId` is the capability that DECIDED the image, because that is the
 * one the failure is about: a browser forces the desktop image, and the
 * refusals that reach here (`desktop_pin_conflict`, desktop capacity) are
 * desktop refusals. Without a browser it stays what it has always been.
 */
function describeSandboxConsumer(
  target: PinnedHostExecutionSpec,
  hostedBrowserAvailable: boolean,
): {
  label: string;
  toolId: string;
} {
  const wantsBash = targetWantsBash(target);
  const wantsBrowser = targetWantsBrowser(target, hostedBrowserAvailable);
  const parts: string[] = [];
  if (wantsBash) parts.push("the shell");
  if (wantsBrowser) parts.push("the browser");
  if ((target.agentLoop ?? target.harness)) parts.push(`the ${(target.agentLoop ?? target.harness)} harness`);
  const label =
    parts.length === 0
      ? "the disposable computer"
      : parts.length === 1
        ? parts[0]!
        : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return {
    label,
    toolId: wantsBrowser ? "browser" : wantsBash ? "bash" : "harness",
  };
}

async function runJourneyFanOut(
  opts: StartJourneyRunOptions & { hub: JourneyRunStreamHub },
): Promise<void> {
  const {
    runId,
    projectId,
    hosts,
    personaSnapshot,
    sessionsPerTarget,
    maxTurns,
    hasRubric,
    convexHttpUrl,
    getBearer,
    managerFactory,
    abortSignal,
    hub,
  } = opts;

  const runStartedAt = Date.now();

  // Run-level stop controller. Aborting it cancels every in-flight session's
  // turns; composed with the incoming abort so a shutdown/cancel does the same.
  const budgets = swarmRunBudgets(
    opts.budgets,
    hosts.filter((host) => runsLocally(opts, host.harness)).length *
      sessionsPerTarget,
  );

  // The RUN's clock. Nested under the caller's abort (shutdown / cancel) and
  // composed with `runStop`, the spend-cap short-circuit — so every session's
  // turns are cancelled by whichever of the three trips first.
  //
  // A swarm run had no wall-clock bound at all before this: `maxTurns` bounds
  // how many turns a session takes, never how long they take, so a fan-out
  // against a wedged host could sit open indefinitely, holding its sandboxes
  // and its spend.
  const runDeadline = withDeadline(abortSignal, budgets.runTimeoutMs, "run");
  // Web client targets share the swarm's web accounts, one session per account.
  const webAccounts = createSwarmWebAccounts({ projectId, runId, getBearer });
  const runStop = new AbortController();
  const sessionSignals = composeAbortSignals([
    runDeadline.signal,
    runStop.signal,
  ]);
  const sessionSignal = sessionSignals.signal;

  // FUNDING. A sponsored conversation is paid by MCPJam's platform budget, so
  // an organization spend cap cannot stop it and a platform limit must not stop
  // a credit-funded one. The run therefore has two stop scopes below the
  // run-level one: `creditStop` (org spend cap: credit-funded conversations
  // only) and `sponsoredStop` (platform capacity: sponsored only). A run with no
  // sponsored conversations never uses either and keeps the whole-run stop.
  const fundingByConversation = new Map<string, SwarmAttemptFunding>();
  for (const entry of opts.sessionFunding ?? []) {
    fundingByConversation.set(
      `${entry.targetId}\u0000${entry.sessionIdx}`,
      entry.funding,
    );
  }
  const isSponsored = (
    target: PinnedHostExecutionSpec,
    sessionIdx: number,
  ): boolean =>
    !!target.targetId &&
    fundingByConversation.get(`${target.targetId}\u0000${sessionIdx}`) ===
      "starter";
  const targetHasSponsored = (target: PinnedHostExecutionSpec): boolean => {
    for (let i = 0; i < sessionsPerTarget; i++) {
      if (isSponsored(target, i)) return true;
    }
    return false;
  };
  const runHasSponsored = hosts.some(targetHasSponsored);
  const creditStop = new AbortController();
  const creditSignals = composeAbortSignals([
    runDeadline.signal,
    runStop.signal,
    creditStop.signal,
  ]);
  const creditSignal = creditSignals.signal;
  // Set when MCPJam's platform could not pay for a sponsored conversation.
  let sponsoredStop: SponsoredPlatformFailure | undefined;
  // Set on an org spend-cap breach — halts scheduling across ALL hosts.
  let spendCapTripped = false;
  let spendCapMessage: string | undefined;
  // The refusal's structured step, stored beside the sentence on every
  // attempt the spend cap closes.
  let spendCapRecovery: CreditRecovery | undefined;
  let stoppedByBackend = false;

  // Every attempt response is another opportunity to observe a durable stop.
  const reportRunAttempt: typeof reportAttempt = async (...args) => {
    const result = await reportAttempt(...args);
    if (result.canceled) {
      stoppedByBackend = true;
      runStop.abort();
    }
    return result;
  };

  // Reads the RUN deadline's signal, not the raw abort: a run that spent its
  // budget must stop handing out new sessions, and the raw signal knows
  // nothing about that bound.
  const stopScheduling = () =>
    runStop.signal.aborted || runDeadline.signal.aborted === true;
  // Whether a conversation of the given funding may still START. The run-level
  // stop applies to both; the spend cap stops only credit-funded conversations
  // and platform capacity only sponsored ones.
  const canStart = (sponsored: boolean): boolean =>
    !stopScheduling() &&
    !(sponsored ? sponsoredStop !== undefined : creditStop.signal.aborted);

  // Independent heartbeat: an interval timer (NOT gated on turn/attempt
  // completion) started before the first attempt and stopped in `finally`.
  // Single-flight so a slow heartbeat can't stack. One per run.
  let heartbeatInFlight = false;
  let heartbeatActive = true;
  const heartbeat = setInterval(() => {
    if (abortSignal?.aborted || stoppedByBackend) return;
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;
    // Re-resolved on every beat, including browser-launched runs, so
    // heartbeat authorization survives expiration of the launch credential.
    getBearer()
      .then((bearer) =>
        heartbeatJourneyRun(convexHttpUrl, bearer, { projectId, runId }),
      )
      .then((status) => {
        if (!heartbeatActive || status === undefined || status === "running") {
          return;
        }
        stoppedByBackend = true;
        logger.info("[swarm.runner] backend ended run; stopping execution", {
          runId,
          status,
        });
        runStop.abort();
      })
      .catch((err) => {
        logger.warn("[swarm.runner] heartbeat failed", {
          runId,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, HEARTBEAT_INTERVAL_MS);

  // On shutdown/abort (or a spend-cap short-circuit) the run's `sessionSignal`
  // is forwarded into BOTH the shared core's turn drain AND the persona driver
  // (`swarmPersonaNextTurn`, below), so the one place a session could previously
  // park uncancellably for up to 120s is now cancellable. Every in-flight
  // session therefore unwinds promptly and reports its OWN accurate terminal via
  // the normal path below (`failed` for an interrupted session, or its real
  // outcome if it finished first) — with the transcript already persisted. There
  // is no eager per-attempt abort report to race that normal terminal, so no
  // session is misclassified on shutdown. The run-level `finalizeRun` on abort
  // still sweeps never-claimed `pending` attempts, and the backend stale-run
  // cron remains the hard backstop for anything that still can't unwind.

  logEvent("run.start", {
    runId,
    targetCount: hosts.length,
    sessionsPerTarget,
    maxTurns,
    maxConcurrentTargets: Math.min(MAX_CONCURRENT_TARGETS, hosts.length),
  });

  // Whether THIS process can run the ephemeral-sandbox path end to end. Checked
  // once per run: provision and release share one credential set, so a server
  // that could boot a box but not tear one down would burn paid sandboxes until
  // the GC cron noticed.
  // The FLAG decides whether the ephemeral regime is in force; the DATA PLANE
  // decides whether we can actually honour it. Keeping them apart matters: with
  // the flag on and the data plane unconfigured, a target that wants bash must
  // FAIL, not quietly run without it. Collapsing the two into one boolean is
  // what let an unavailable service turn into a silently degraded green run —
  // the same shape as the harness gate below.
  const ephemeralSandboxes = canProvisionSwarmSandboxes();

  // --- Run one target's sessions SEQUENTIALLY ------------------------------
  const runTarget = async (target: PinnedHostExecutionSpec): Promise<void> => {
    /**
     * Per-TARGET resolution: a target's setup (harness admission, pinned-skill
     * fetch) runs before its first session, so it gets its own read rather than
     * inheriting one minted at launch.
     *
     * DECLARED here, RESOLVED inside the guarded block below. Minting can fail
     * — a delegated JWT is an outbound call — and resolving it out here would
     * reject `runTarget` itself, which rejects the worker, which rejects the
     * `Promise.all` over workers, which skips both the other targets and the
     * run-level finalize. One expired credential would leave a whole run's
     * attempts `pending` with nothing having recorded why. Inside the try, the
     * same failure lands in the target-level catch, which finalizes this
     * target's attempts and lets the other workers carry on.
     */
    let bearer: string | undefined;
    const hostId = target.hostId;
    const targetId = target.targetId;
    const modelId = target.modelId;
    // Hoisted so the worker-level catch below knows how far this target got and
    // can finalize the attempts it left behind.
    let sessionIdx = 0;
    // Whether this runner's claim on `sessionIdx` applied. Until it has, the
    // attempt may be another runner's, so the catch's sweep leaves alone any
    // attempt whose claim doesn't apply.
    let claimedSessionIdx = false;
    let targetSponsorshipRejected = false;
    // A pure property read, so it lives OUT here where both the per-target
    // admission block and the per-attempt binding check can see it — and
    // outside the fail-closed guard below, which is only for things that can
    // throw.
    const localHarness = runsLocally(opts, (target.agentLoop ?? target.harness));
    // A web client drives the vendor's website: no box, the same preflight.
    const webClientTarget = isWebClientRuntimeId(target.agentLoop ?? target.harness);
    const harnessNeedsBox =
      (target.agentLoop ?? target.harness) !== undefined && !localHarness && !webClientTarget;
    // A target on the org's vendor key (Cursor) runs on the customer's own
    // vendor account. Read without throwing on a harness this build lacks.
    const externalAccount =
      orgKeyHarnessName(target.agentLoop ?? target.harness) !== undefined;
    // Assigned inside the try, once the model is RESOLVED — see the harness
    // admission block below.
    let harnessTargetBlockedReason: string | undefined;
    let harnessTargetIntent: SandboxIntent | undefined;
    // Setup and grounding are sponsored when ANY of the target's conversations
    // is (the backend requires one sponsored attempt to honour the claim), and
    // then they answer only to the run-level stop.
    const targetSponsored = targetHasSponsored(target);
    const targetSignal = targetSponsored ? sessionSignal : creditSignal;
    try {
      assertNativeDiscovery({ required: target.requireNativeToolDiscovery });
      // Nothing left that could start: a spend cap or platform limit already
      // stopped everything this target has. Its attempts stay pending for the
      // run-level finalize (never claimed, so sponsored ones are refunded).
      //
      // A target whose setup is platform-paid is skipped once the platform has
      // stopped sponsored work: its setup would be refused, and it never falls
      // back to the customer's credits. Its credit-funded conversations cannot
      // run without that setup, so they end as missing prerequisites, the same
      // as when the setup is refused, rather than under the run-level sweep's
      // platform-capacity label.
      const sponsoredSetupBlocked =
        !!opts.setupWrites && targetSponsored && sponsoredStop !== undefined;
      if (
        !Array.from({ length: sessionsPerTarget }, (_, i) =>
          canStart(isSponsored(target, i)),
        ).some(Boolean) ||
        sponsoredSetupBlocked
      ) {
        const hasCreditConversation = Array.from(
          { length: sessionsPerTarget },
          (_, i) => !isSponsored(target, i),
        ).some(Boolean);
        if (sponsoredSetupBlocked && hasCreditConversation && canStart(false)) {
          const skipBearer = await getBearer().catch(() => undefined);
          if (skipBearer) {
            await finalizeTargetAttempts(
              {
                convexHttpUrl,
                bearer: skipBearer,
                projectId,
                runId,
                target,
                fundingScope: "credits",
              },
              {
                terminalStatus: "failed",
                errorCode: "prerequisites_unavailable",
                errorMessage: SETUP_PLATFORM_STOPPED_MESSAGE,
              },
            );
          }
        }
        return;
      }
      bearer = await getBearer();
      if (localHarness) assertLocalHarnessCapabilities({ builtInToolIds: target.builtInToolIds, browserToolPolicy: target.browserToolPolicy, computerEnvironmentId: target.computerEnvironment ? "configured" : undefined, harnessId: (target.agentLoop ?? target.harness) });

      // Resolve the pinned id once per target without refetching the live host.
      // A model-less / unresolvable pinned spec throws HERE, before any
      // attempt is claimed — the catch finalizes this target's pending attempts.
      const modelDefinition = await swarmTargetModelDefinition(target, {
        projectId,
        bearerToken: bearer,
      });
      const modelSelection = swarmTargetBackendSelection(target);
      const targetSettings = swarmTargetSettings(target, modelDefinition);
      // The persona answers the client's approvals and clicks its Apps only
      // where the shared client interface is rolled out to the launcher. The
      // PostHog flag is the one switch; there is no deployment env var.
      const personaClientActions = await sharedInterfaceEnabled(`Bearer ${bearer}`);
      let requiresPersonaApprovals = false;

      // B-isolation F4/phase 6 — a harness target runs on ITS OWN disposable box
      // or it does not run at all.
      //
      // `runHarnessTurn` never goes through `resolveHostTools`. Given an explicit
      // ephemeral binding it uses that box; given none it reserves the launcher's
      // PERSONAL computer, which every other session in the run would also be
      // using — the contamination this work exists to remove, wearing a fix. So
      // the rule is: a harness with no binding is refused. There is no fall back
      // to the personal computer for a journey.
      //
      // Per-TARGET here (does this target's configuration make a box possible at
      // all); the per-ATTEMPT check below decides whether one actually arrived.
      // Neither is gated on `ephemeralSandboxes`, deliberately — that also
      // requires the data plane to be configured, and tying a refusal to provision
      // CAPABILITY would mean an unconfigured or briefly broken sandbox service
      // silently re-enables the very path this rule closes. Availability must
      // never widen what is allowed. (The `MCPJAM_SWARM_EPHEMERAL_BASH` flag that
      // used to gate this is gone — ephemeral is simply how swarms run now.)
      // ADMISSION, computed once per target and FAIL-CLOSED on any throw.
      //
      // Everything in here reads the immutable snapshot and asks "may this
      // target run at all". Several steps can throw on a snapshot this build
      // does not understand — `getHarnessAdapter` on a harness id written by a
      // newer backend, a policy reader on a malformed profile — and a throw
      // escaping into `runTarget`'s catch would finalize the target's attempts
      // with a raw internal message instead of the refusal a run reader can
      // act on.
      //
      // It is guarded HERE rather than left to that catch for a reason worth
      // stating: this block is where new admission rules get added, and the
      // per-target catch's promise is only as strong as its newest line. A
      // rule that throws should refuse ITS target with a stated reason, never
      // reach for a generic handler, and never be more permissive than the
      // rule it failed to evaluate.
      try {
        const dispatch = resolveAgentLoop(target);
        requiresPersonaApprovals = Boolean(
          dispatch.harnessId &&
            !webClientTarget &&
            appliedToolApproval("synthetic", target.requireToolApproval) &&
            hasSelectedMcpServersForAdmission(target) &&
            (resolveBrowserHostCapabilities(target) ?? DEFAULT_BROWSER_HOST_CAPABILITIES)
              .serverTools,
        );
        // The target asked for a harness but its configuration can never yield a
        // box — no computer attached, or the environment pins no usable image. That
        // is knowable before the first attempt, so say it once, precisely.
        harnessTargetIntent = harnessNeedsBox
          ? sandboxIntentFor(target, hostedBrowserAdvertisable())
          : undefined;
        //
        // AND the same preflight interactive chat runs. Until phase 6 the swarm
        // path refused every harness outright, so it never needed one; admitting
        // harness targets means inheriting every rule chat already enforces, not
        // inventing a swarm-specific subset. `checkHarnessRuntimeAvailable` is the
        // shared gate (`web/chat-v2.ts`, `mcp/chat-v2.ts`) and covers, among
        // others, the three that bite hardest here:
        //
        //   - MODEL ELIGIBILITY. `resolveTurnRuntime` sends a non-MCPJam model on a
        //     local-runtime org-BYOK provider to the DIRECT engine, whose branch
        //     never forwards `harness` or `harnessSandboxBinding` at all. Without
        //     this the target would be admitted, boot a paid box, and silently run
        //     emulated with the box untouched.
        //   - ENTERPRISE-MANAGED (XAA) AUTHORIZATION. The harness reaches MCP
        //     servers through a signed proxy whose token cannot carry the host's
        //     policy, so a harness turn could bypass enforcement. The snapshot
        //     carries `mcpProfile` verbatim and `swarm-runs.ts` already reads the
        //     policy out of it for the MCP manager — this feeds the same value to
        //     the harness gate.
        //   - APPROVAL vs MCP TOOLS. Whether a harness can pause on the surface
        //     its MCP tools actually run on. A swarm keeps the target's switch
        //     and MCPJam denies each request the runtime pauses on, so a
        //     runtime that cannot pause there is refused.
        //
        // Deliberately NOT re-derived as a local subset: a rule added to the chat
        // preflight later must apply here too, and the only way to guarantee that
        // is to call the same function.
        const harnessAvailability =
          (target.agentLoop ?? target.harness) === undefined
            ? undefined
            : checkHarnessRuntimeAvailable({
                harnessId: dispatch.harnessId!,
                surface: "swarms",
                localExecution: localHarness,
                requireToolApproval: appliedToolApproval(
                  "synthetic",
                  target.requireToolApproval,
                ),
                // PLUGIN servers count. A target whose MCP servers come solely
                // from a plugin has an empty `serverIds` and would otherwise slip
                // the approval gate this exists to close. The snapshot's pinned
                // list is the right input here even though `swarm-runs.ts`
                // re-gates it against the live plugin lifecycle at connect time:
                // this is an admission decision, and over-counting refuses a host
                // that advertises an approval gate it cannot enforce — the
                // fail-closed direction.
                hasSelectedMcpServers: hasSelectedMcpServersForAdmission({
                  ...(target.serverIds ? { serverIds: target.serverIds } : {}),
                  ...(target.pluginServerIds
                    ? { pluginServerIds: target.pluginServerIds }
                    : {}),
                }),
                // The RESOLVED definition — the SAME one the turn runs on. The
                // gate derives eligibility and the canonical id from it, so this
                // cannot disagree with what `resolveTurnRuntime` decides. Passing
                // the raw pinned string instead is how a bare hosted id
                // (`gpt-5-nano`) reads as non-hosted and a legitimate target gets
                // refused — and, in the other direction, how a BYOK model slips
                // through and silently runs emulated.
                model: {
                  id: String(modelDefinition.id),
                  provider: modelDefinition.provider,
                  hosted: modelDefinition.hosted,
                },
                // The same pinned id under the name the external-account rule
                // reads. Identical to `model.id` here — a swarm target has no
                // request body to override it — and passed explicitly so it
                // STAYS identical if that ever stops being true.
                hostModelId: modelId,
                // The saved selection's effort: a harness that cannot apply it
                // refuses the target here, before a box is booted.
                ...(swarmTargetReasoningEffort(target) !== undefined
                  ? { reasoningEffort: swarmTargetReasoningEffort(target) }
                  : {}),
                // TRI-STATE, read without throwing, and INVALID counts as ON —
                // the same call `mcp/chat-v2.ts` makes. `xaaPolicyFromMcpProfile`
                // (the web route's variant) THROWS a 409 on a malformed profile,
                // which is right for an HTTP handler and wrong here: it would
                // surface as an exception carrying a message aimed at an API
                // client instead of a refusal a run reader can act on.
                //
                // A malformed enterprise policy must never be MORE permissive
                // than a valid one, so `invalid` gets exactly the treatment `on`
                // gets. Absent `mcpProfile` (a target snapshotted before the
                // field existed) reads as "off", matching chat's
                // absent-host-config path.
                xaaEnterprisePolicyOn:
                  readXaaEnterprisePolicy(target.mcpProfile).kind !== "off",
                // A swarm's results are compared, so an unverified harness ×
                // model pair is refused, not run with a warning.
                purpose: "swarm",
                // The target's saved selection: an org connection on the
                // harness's own vendor runs on the organization's key.
                ...(modelSelection ? { selection: modelSelection } : {}),
              });
        const harnessName = harnessDisplayName((target.agentLoop ?? target.harness) ?? "");
        harnessTargetBlockedReason = webClientTarget
          ? harnessAvailability && !harnessAvailability.ok
            ? harnessAvailability.reason
            : undefined
          : !harnessNeedsBox
          ? undefined
          : !targetWantsHarnessBox(target)
          ? `The ${harnessName} client needs a computer. Attach a computer to this client to continue.`
          : harnessAvailability && !harnessAvailability.ok
          ? harnessAvailability.reason
          : harnessTargetIntent?.kind === "skip"
          ? `The ${harnessName} client needs a cloud computer. ` +
            // Only an UNAVAILABLE pin lands here, and only on a run
            // created before the backend began refusing such a target at
            // launch: a harness target that pinned nothing boots the
            // default template instead (`sandboxIntentFor`). The reason
            // names the broken pin, and the target is refused before any
            // box is booted for it.
            `${(harnessTargetIntent.reason ?? "The computer image this target pinned is unavailable")
              .trim()
              .replace(/\.$/, "")}. ` +
            "Choose an available computer image for this environment, then run the swarm again."
          : undefined;
      } catch (err) {
        // Fail CLOSED and name what happened. We do not know WHICH rule threw,
        // so the message stays honest about that rather than guessing.
        harnessTargetIntent = undefined;
        harnessTargetBlockedReason =
          "This target's harness configuration could not be validated, so it " +
          "cannot run: " +
          (err instanceof Error ? err.message : String(err));
        logger.error(
          "[swarm.runner] harness admission threw; refusing target",
          err,
          { runId, hostId, targetId },
        );
      }

      if (
        requiresPersonaApprovals &&
        !harnessTargetBlockedReason &&
        !personaClientActions
      ) {
        const errorCode = "persona_approval_unavailable";
        const errorMessage =
          "Swarms can't answer this client's tool approval prompts for your account yet. Turn off Require tool approval for this client, then run the swarm again.";
        if (targetId) {
          await finalizeTargetAttempts(
            { convexHttpUrl, bearer, projectId, runId, target },
            { terminalStatus: "failed", errorCode, errorMessage },
          );
        } else {
          await markRemainingTargetAttemptsFailed(
            {
              convexHttpUrl,
              bearer,
              projectId,
              runId,
              target,
              reportAttemptFn: reportRunAttempt,
            },
            0,
            sessionsPerTarget,
            errorCode,
            errorMessage,
            true,
          );
        }
        return;
      }

      // Resolve the target's pinned skills up front (D3, fail-closed).
      // Undefined ⇒ legacy live-pool semantics; a source (possibly empty) ⇒ the
      // authoritative pinned set — env targets NEVER touch the live skills query.
      // A persistent fetch failure / 404 / hash mismatch throws HERE, before any
      // attempt is claimed, and the worker-catch finalizes the target's attempts
      // `failed` — never a silent skill-less run.
      const pinnedSkillSource = await resolveTargetPinnedSkills({
        target,
        projectId,
        runId,
        convexHttpUrl,
        bearer,
        signal: targetSignal,
      });

      if (!harnessTargetBlockedReason && !stopScheduling()) {
        await prepareTargetGrounding({
          runId,
          projectId,
          target,
          persona: personaSnapshot,
          goal: opts.goal,
          setupWrites: opts.setupWrites,
          modelDefinition,
          managerFactory,
          convexHttpUrl,
          bearer,
          getBearer,
          signal: targetSignal,
          sponsored: targetSponsored,
          swarmMcpTraffic: opts.swarmMcpTraffic,
          isRunTimeout: () =>
            runDeadline.firedClock() === "run" && !abortSignal?.aborted,
        });
      }

      for (sessionIdx = 0; sessionIdx < sessionsPerTarget; sessionIdx++) {
        claimedSessionIdx = false;
        // Run-level stop (shutdown/cancel/deadline) halts THIS target too.
        if (stopScheduling()) return;
        // Funding-scoped stop: a spend cap skips this target's credit-funded
        // conversations and platform capacity its sponsored ones. Skipped
        // conversations stay pending and are swept by the run-level finalize.
        const sponsored = isSponsored(target, sessionIdx);
        if (!canStart(sponsored) || (sponsored && targetSponsorshipRejected))
          continue;
        const attemptSignal = sponsored ? sessionSignal : creditSignal;

        // Queue before claiming an attempt or starting its deadline. Release
        // after each session so other runs share the machine fairly.
        let releaseLocalSlot: (() => void) | undefined;
        let webSession: SwarmWebSession | undefined;
        if (runsLocally(opts, (target.agentLoop ?? target.harness))) {
          try {
            releaseLocalSlot = await acquireLocalHarnessSlot(attemptSignal);
          } catch (err) {
            // A stop scoped to credit-funded conversations ends this wait: go
            // on to the target's sponsored conversations, not fail the target.
            if (attemptSignal.aborted && creditStop.signal.aborted && !stopScheduling()) continue;
            throw err;
          }
        }
        try {
        // A web client session waits for a free account and holds it for all
        // its turns. Like the local slot: before the claim, the deadline and
        // this session's token, so a long wait doesn't age the token.
        try {
          webSession = await webAccounts.acquire(target.agentLoop ?? target.harness, attemptSignal);
        } catch (err) {
          if (attemptSignal.aborted && creditStop.signal.aborted && !stopScheduling()) continue;
          throw err;
        }
        // Per-SESSION re-resolution — the granularity that actually bounds
        // staleness. Everything constructed below bakes this value in for the
        // session's lifetime: the browser-artifact outbox, the widget-snapshot
        // persist, the `authHeader` the shared turn core carries, and the
        // persona-next-turn calls. Re-reading here means the worst case is one
        // long session outliving its token, not the whole run.
        bearer = await getBearer();
        if (stoppedByBackend) return;
        // The same value, as a `const`, for the callbacks below. `bearer` is a
        // reassigned `let` (and now starts undefined until the first mint), so
        // TypeScript drops its narrowing the moment it is read inside a
        // closure. Binding it here keeps those reads typed AND documents that a
        // callback fired later in the session uses the token this session began
        // with — which is the intended semantics, not an accident.
        const sessionBearer = bearer;
        // Same reason, for the loop counter: `sessionIdx` is hoisted to the
        // worker scope so the catch can finalize the attempts this target left
        // behind, so a closure reads wherever the loop has since advanced to —
        // not the session it was created for.
        const attemptSessionIdx = sessionIdx;

        // Deterministic claim key — the immutable chatSessionId the attempt is
        // claimed with and every persist + terminal reuse (shared mint, D1: env
        // targets key on environmentRef.environmentId so two env targets on the
        // SAME host can never collide).
        const chatSessionId = swarmAttemptChatSessionId(
          runId,
          targetSessionIdentity(target),
          sessionIdx,
        );
        // Attempt-scoped: per-turn widget capture walks the FULL accumulated
        // transcript, so without this an early widget is re-fetched and
        // re-uploaded on every later turn.
        const capturedWidgetToolCallIds = new Set<string>();
        // Attempt-scoped durable capture of what the headless Chromium produced
        // (render observations, Computer Use steps, the replay `.webm`). Swarms
        // are the ONE surface that opts into Computer Use, so they generate the
        // richest interaction record — and until this existed they kept none of
        // it. No scenarioId/accessVersion: the write authorizes through the
        // mutation's direct-session branch, where this runner IS the launcher
        // who owns every session row the run mints.
        const browserArtifacts = createBrowserArtifactOutbox({
          chatSessionId,
          convexAuthToken: bearer,
          logScope: "swarm.runner",
        });

        // CLAIM before executing: the `running` transition requires the
        // chatSessionId and is immutable thereafter. Persistence is LAUNCHER-gated
        // and requires the chatSessionId to match this claim, so it MUST come
        // after. A claim failure skips the session (we can't run without it).
        let claim: { ok: true; applied: boolean };
        try {
          claim = await reportRunAttempt(convexHttpUrl, bearer, {
            projectId,
            runId,
            hostId,
            ...(targetId ? { targetId } : {}),
            sessionIdx,
            status: "running",
            chatSessionId,
          });
        } catch (err) {
          logger.error(
            "[swarm.runner] attempt claim failed; skipping session",
            err,
            { runId, hostId, targetId, sessionIdx },
          );
          continue;
        }

        // A heartbeat may have ended the run while the claim was in flight.
        if (stoppedByBackend) return;

        // Duplicate-launch guard: a duplicate-delivered launchKey dedupes to the
        // SAME runId, so two runners can iterate the SAME (run, host, sessionIdx)
        // and both claim `running` with the identical deterministic chatSessionId.
        // The backend applies the pending → running transition exactly once and
        // returns `applied: false` to the LOSER (its claim was a no-op replay of a
        // claim a sibling runner already made). The loser MUST NOT execute the
        // session — running it would double-persist and DOUBLE-BILL the same
        // attempt. Skip it: the winning runner (applied: true) owns execution and
        // the terminal report.
        if (!claim.applied) {
          logger.warn(
            "[swarm.runner] attempt already claimed by another runner; skipping session",
            { runId, hostId, sessionIdx },
          );
          continue;
        }
        claimedSessionIdx = true;

        const attemptStartedAt = Date.now();
        logEvent("attempt.start", {
          runId,
          hostId,
          targetId,
          sessionIdx,
          modelId,
        });

        const envelope: SwarmStreamEnvelope = {
          runId,
          hostId,
          ...(targetId ? { targetId } : {}),
          chatSessionId,
          sessionIndex: sessionIdx,
        };
        const emit = bindSessionEmit(hub, envelope);
        emit({ type: "attempt_status", status: "running" });

        // ── Per-attempt disposable sandbox (B-isolation) ──────────────────
        //
        // Provisioned AFTER the claim, because the backend binds the
        // reservation to a claimed, running attempt: a box may only exist for
        // work that is actually happening. Released in the `finally` below,
        // which is why it is declared out here.
        let attemptSandbox: ProvisionedAttemptSandbox | undefined;
        let bashUnavailableReason: string | undefined;
        // WHAT this target needs the box FOR. Until phase 6 that was always
        // `bash`, so the branches below could hardcode "shell" in their
        // operator-facing copy; a harness-only target (no `bash` in
        // `builtInToolIds`) now reaches the same branches, and telling its
        // operator to look at a tool they never configured sends them the wrong
        // way. `toolId` matters too — the UI keys the notice on it, and
        // "bash was suppressed" is not what happened.
        // Resolved ONCE and shared with `sandboxIntentFor` below: the two
        // must agree about whether a browser is in play, or the notice
        // describes a consumer the intent never provisioned for.
        const hostedBrowserAvailable = hostedBrowserAdvertisable();
        const sandboxConsumer = describeSandboxConsumer(
          target,
          hostedBrowserAvailable,
        );
        // A target already known to be unrunnable (harness, no box possible)
        // gets refused by the shared core before any tool runs, so provisioning
        // would boot a paid box purely to release it unused — once per
        // configured session. A web client never uses one, whatever computer
        // or image it carries: the vendor's app runs on the vendor's site, and
        // none of MCPJam's own tools reach it, so no shell notice applies.
        if (!harnessTargetBlockedReason && !webClientTarget) {
          const intent = sandboxIntentFor(
            target,
            hostedBrowserAvailable,
            localHarness,
          );
          if (intent.kind === "skip" && intent.reason) {
            // The target ASKED for a shell and the environment can't give it
            // one. Hand the launch-time reason to the shared core, which emits
            // it through the SAME `onToolSuppressed` notice the resolver
            // already fires — one notice, naming the real problem, instead of
            // two saying different things.
            bashUnavailableReason = intent.reason;
          }
          if (intent.kind === "provision" && !ephemeralSandboxes) {
            // The target asked for a reproducible shell and this server cannot
            // supply one at all (no Convex URL / service token / vendor key).
            // Running it bash-less would be the degraded-but-green outcome the
            // whole design refuses — fail the attempt with a reason an operator
            // can act on.
            const message =
              "This server is not configured to provision disposable " +
              "sandboxes (the computers data plane is unavailable), so this " +
              `session cannot run ${sandboxConsumer.label} its target requires.`;
            logger.error(
              "[swarm.runner] a target needs a disposable sandbox but the data plane is unconfigured",
              undefined,
              {
                runId,
                targetId,
                sessionIdx,
              },
            );
            emit({
              type: "session_notice",
              kind: "tool_suppressed",
              toolId: sandboxConsumer.toolId,
              message,
            });
            emit({
              type: "attempt_status",
              status: "failed",
              errorMessage: humanizeSwarmAttemptErrorMessage(message),
              errorCode: "sandbox_unavailable",
            });
            await reportRunAttempt(convexHttpUrl, bearer, {
              projectId,
              runId,
              hostId,
              ...(targetId ? { targetId } : {}),
              sessionIdx,
              status: "failed",
              chatSessionId,
              errorCode: "sandbox_unavailable",
              errorMessage: humanizeSwarmAttemptErrorMessage(message),
            }).catch((err) => {
              logger.error(
                "[swarm.runner] failed to report sandbox-unavailable terminal",
                err,
                { runId, targetId, sessionIdx },
              );
            });
            logEvent("attempt.finish", {
              runId,
              hostId,
              targetId,
              sessionIdx,
              status: "failed",
              durationMs: Date.now() - attemptStartedAt,
              modelSource: modelId,
            });
            continue;
          }
          if (intent.kind === "provision") {
            const provisioned = await provisionAttemptSandbox({
              bearer,
              runId,
              targetId: targetId ?? hostId,
              sessionIdx,
              // WHICH IMAGE this attempt needs — a browser target boots the
              // stock desktop one. Absent for everything else, so a terminal
              // request stays byte-identical on the wire.
              ...(intent.runtimeKind === "desktop-browser"
                ? { runtimeKind: "desktop-browser" as const }
                : {}),
              signal: attemptSignal,
              timeoutMs: runDeadline.remainingMs(),
            });
            if (provisioned.ok) {
              attemptSandbox = provisioned.sandbox;
            } else {
              // A provision cancelled by the RUN-LEVEL stop (shutdown, user
              // cancel, or another target's spend-cap short-circuit) is an
              // ABORT ARTIFACT, not this attempt's own failure. Leave the
              // attempt untouched and return — exactly what the
              // `stopScheduling()` early return and the worker catch do.
              // `finalizeRunPendingAttempts` sweeps `running` attempts as well
              // as `pending` ones, so the run-level finalizer classifies this
              // correctly (`rate_limited`/`spend_cap_exceeded` on a cap breach,
              // `runner_shutdown` on a cancel). Any terminal written here would
              // out-race that and record a misleading cause.
              if (provisioned.code === "aborted" || attemptSignal.aborted) {
                logEvent("attempt.provision_aborted", {
                  runId,
                  hostId,
                  targetId,
                  sessionIdx,
                });
                // A stop scoped to credit-funded conversations still lets this
                // target's sponsored ones run; `canStart` skips the rest.
                if (creditStop.signal.aborted && !stopScheduling()) continue;
                return;
              }
              // Otherwise the target asked for a REPRODUCIBLE shell and we
              // could not supply one. Running the session bash-less would be a
              // silent validity change — the degraded-but-green outcome is
              // harder to notice than a red one — so fail this attempt
              // honestly. The run continues; only this session is lost.
              logger.warn("[swarm.runner] sandbox provision failed", {
                runId,
                targetId,
                sessionIdx,
                code: provisioned.code,
                error: provisioned.message,
              });
              const failure = {
                status: "failed" as SwarmAttemptStatus,
                errorCode: provisioned.code,
                errorMessage: humanizeSwarmAttemptErrorMessage(
                  provisioned.message,
                ),
              };
              emit({
                type: "session_notice",
                kind: "tool_suppressed",
                toolId: sandboxConsumer.toolId,
                message: provisioned.message,
              });
              emit({
                type: "attempt_status",
                status: failure.status,
                errorMessage: failure.errorMessage,
                errorCode: failure.errorCode,
              });
              try {
                await reportRunAttempt(convexHttpUrl, await getBearer(), {
                  projectId,
                  runId,
                  hostId,
                  ...(targetId ? { targetId } : {}),
                  sessionIdx,
                  status: failure.status,
                  chatSessionId,
                  errorCode: failure.errorCode,
                  errorMessage: failure.errorMessage,
                });
              } catch (err) {
                logger.error(
                  "[swarm.runner] failed to report sandbox-failure terminal",
                  err,
                  { runId, targetId, sessionIdx },
                );
              }
              // Same terminal accounting as every other exit, so attempts that
              // died at provisioning aren't invisible to duration metrics.
              logEvent("attempt.finish", {
                runId,
                hostId,
                targetId,
                sessionIdx,
                status: failure.status,
                durationMs: Date.now() - attemptStartedAt,
                modelSource: modelId,
              });
              // The organization's own limit (the native harness trial): no
              // other target escapes it, so the run stops as it does when the
              // same refusal reaches a turn.
              if (isAccountLimit(undefined, provisioned.code)) {
                spendCapTripped = true;
                spendCapMessage = failure.errorMessage;
                if (runHasSponsored) creditStop.abort();
                else runStop.abort();
                logEvent("run.spend_cap_short_circuit", {
                  stopReason: "organization_usage_limit",
                  scopedToCredits: runHasSponsored,
                  runId,
                  hostId,
                  targetId,
                  sessionIdx,
                });
                if (!runHasSponsored) return;
              }
              continue;
            }
          }
        }

        // PER-ATTEMPT harness gate. The target-level check above ruled out the
        // configurations that could never yield a box; this one is about the
        // box that was (or wasn't) actually produced for THIS attempt — the
        // data plane being unconfigured, or provisioning having been skipped.
        // A harness with no binding must never be handed to the shared core:
        // `runHarnessTurn` would fall back to reserving the launcher's shared
        // personal computer.
        const harnessBlockedReason = webClientTarget
          ? harnessTargetBlockedReason
          : !harnessNeedsBox
          ? undefined
            : (harnessTargetBlockedReason ??
            (attemptSandbox
              ? undefined
              : "This session could not get a disposable sandbox for its " +
                `${(target.agentLoop ?? target.harness)} harness. A swarm harness never falls back ` +
                "to the launcher's shared project computer, so this session " +
                  "cannot run."));

        try {
          // Execute the session via the shared core. It owns manager lifecycle +
          // dispose, per-turn persona→drain→persist, browser/widget capture, and
          // failure classification, and NEVER throws (returns a SessionResult).
          // Because it persists per-turn and returns only after the last persist,
          // the transcript is durable before we report the terminal below.
          if (stoppedByBackend) return;
          const runSession = async () => {
            // Prepared for THIS target's harness — a Codex target gets a Codex
            // runtime and grant, never the Claude Code one.
            const localResources = localHarness ? await prepareLocalHarnessRun({ bearer: bearer!, projectId, trustedActor: opts.localHarnessActor, harnessId: localHarnessIdOf((target.agentLoop ?? target.harness)) ?? "claude-code" }) : undefined;
            let serverLabels = [...(target.serverIds ?? []), ...(target.pluginServerIds ?? [])];
            try { return await runSyntheticHostSession({
            runId,
            projectId,
            chatSessionId,
            maxTurns,
            runtime: {
              clientWorkspaceHost: target,
              ...resolveBrowserWidgetSettings(target),
              modelDefinition,
              ...(modelSelection ? { modelSelection } : {}),
              systemPrompt: target.systemPrompt,
              temperature: targetSettings.temperature,
              ...(targetSettings.reasoningEffort
                ? { reasoningEffort: targetSettings.reasoningEffort }
                : {}),
              maxSteps: SWARM_PERSONA_TURN_MAX_STEPS,
              maxOutputTokens: HOSTED_STEP_MAX_OUTPUT_TOKENS,
              ...(webSession ? { webClientRun: webSession.run } : {}),
              requireToolApproval: target.requireToolApproval,
              respectToolVisibility: target.respectToolVisibility,
              runUnloadedToolCalls: target.runUnloadedToolCalls,
              progressiveToolDiscovery: target.progressiveToolDiscovery,
              requireNativeToolDiscovery: target.requireNativeToolDiscovery,
              builtInToolIds: target.builtInToolIds,
              // The unattended browser's only authorization. Threading it is
              // what makes `browser` reachable on a swarm target at all: the
              // runner parses it into an approval delivery, and without one
              // `buildBrowserTools` advertises nothing.
              browserToolPolicy: target.browserToolPolicy,
              browserProfileId: target.browserProfileId,
              browserSessionScope: {
                kind: "swarm_attempt",
                sessionId: chatSessionId,
              },
              modelVisibleMcpToolResults: target.modelVisibleMcpToolResults,
              modelResources: modelResourcesPolicyFromMcpProfile(target.mcpProfile),
              mcpToolResultImageRendering: target.mcpToolResultImageRendering,
              computer: target.computer,
              harness: target.harness,
              agentLoop: target.agentLoop,
              tasks: resolveToolTaskSeam({ tasksPolicy: readTasksPolicy(target), surface: "eval", scope: projectId }),
              ...(localResources ? { harnessExecutionTarget: { ...localResources.target, targetId, sessionIdx } } : {}),
              // The trusted binding to THIS attempt's disposable box. It reaches
              // `resolveHostTools` on `ctx`, never on the host config, so nothing
              // in the (member-readable) run snapshot can forge one.
              ...(attemptSandbox
                ? { sandboxBinding: attemptSandbox.binding }
                : {}),
              // Browser's own desktop, when the shell's box is a pinned image.
              ...(attemptSandbox?.browserBinding
                ? { browserSandboxBinding: attemptSandbox.browserBinding }
                : {}),
              // The SAME box, handed to the harness — which takes it on the
              // handler options rather than through `resolveHostTools`, because
              // `runHarnessTurn` does not use the tool resolver at all. Only
              // for a harness target: the emulated engine has no use for it.
              ...((target.agentLoop ?? target.harness) && attemptSandbox
                ? { harnessSandboxBinding: attemptSandbox.harnessBinding }
                : {}),
              // F4: refuse the harness turn rather than let it reserve the
              // launcher's shared personal computer.
              ...(harnessBlockedReason ? { harnessBlockedReason } : {}),
              // Replaces the resolver's generic "swarms don't get bash" notice
              // with the actual configuration problem, frozen at launch.
              ...(bashUnavailableReason ? { bashUnavailableReason } : {}),
              // Authoritative pinned skills for env-based targets (undefined ⇒
              // legacy live-pool). The shared core plans every turn from them
              // and hands a harness their copies — never a live query.
              ...(pinnedSkillSource ? { pinnedSkillSource } : {}),
              // The target's Project Environment — the GRANT BOUNDARY for its
              // project secrets, and the same id `resolveGrantForSandbox`
              // derives for this attempt's box from the run snapshot. Threaded
              // so a harness turn's BROKERED external-account credential is
              // checked against what THIS environment selects rather than
              // against the whole project. Absent for a legacy host target,
              // which has no environment and so no grant.
              ...(target.environmentRef?.environmentId
                ? { environmentId: target.environmentRef.environmentId }
                : {}),
              // Sponsored conversation: every host step carries the platform
              // claim (only on the MCPJam-hosted rail; the turn refuses
              // anywhere else). Absent for credit-funded conversations.
              ...(sponsored && targetId
                ? { sponsorship: { targetId, sessionIdx: attemptSessionIdx } }
                : {}),
              // Swarm authorizes via project membership — no scenario access
              // version, no scenario id.
            },
            authHeader: `Bearer ${bearer}`,
            // Each attempt gets a fresh manager + browser context, scoped to THIS
            // target's pinned required servers.
            startupServerLabels: () => serverLabels,
            managerFactory: (clientDriver) => managerFactory(target, {
              clientDriver,
              onConnecting: labels => { serverLabels = labels; },
            }),
            // Thread the run-level stop signal (composed with shutdown/cancel) so a
            // spend-cap short-circuit cancels this host's in-flight turns.
            abortSignal: attemptSignal,
            budgets,
            ...(personaClientActions
              ? {
                  enablePersonaAppClicks: true,
                  preferenceBinding: swarmPreferenceBinding,
                  ...(requiresPersonaApprovals && !harnessTargetBlockedReason
                    ? { personaApprovalPresentationAdmitted: true }
                    : {}),
                  nextPersonaClientAction: async (transcriptSoFar, clientAction, signal) =>
                    (await swarmPersonaNextTurn(convexHttpUrl, sessionBearer, {
                      projectId,
                      runId,
                      hostId,
                      ...(targetId ? { targetId } : {}),
                      sessionIdx: attemptSessionIdx,
                      transcriptSoFar,
                      clientAction,
                      signal,
                      ...(sponsored ? { sponsored: true } : {}),
                    })).message,
                }
              : {}),
            nextPersonaTurn: (transcriptSoFar, appControls, recentActions) =>
              swarmPersonaNextTurn(convexHttpUrl, sessionBearer, {
                projectId,
                runId,
                hostId,
                ...(targetId ? { targetId } : {}),
                sessionIdx: attemptSessionIdx,
                transcriptSoFar,
                ...(appControls?.length ? { appControls } : {}),
                ...(recentActions?.length ? { recentActions } : {}),
                // Forward the run-level stop (composed shutdown/cancel + spend-cap
                // runStop) so a short-circuit aborts a parked persona fetch
                // immediately and the session unwinds (instead of lingering up to
                // 120s in the persona call).
                signal: attemptSignal,
                ...(sponsored ? { sponsored: true } : {}),
              }),
            persist: {
              sourceType: "swarm",
              origin: "swarm",
              journeyRunId: runId,
              hostId,
              ...(targetId ? { targetId } : {}),
              personaId: personaSnapshot.personaId,
              personaLabel: personaSnapshot.name,
            },
            emit,
            // Durable browser-artifact capture. The shared core drives the
            // outbox: per-turn takes + flushes, then the terminal
            // capture-before-teardown so the replay video is collected while
            // Chromium is still alive and uploaded once it isn't.
            browserArtifacts,
            // Per-turn MCP App widget-snapshot capture, same as the scenario
            // surface but through `createWidgetSnapshot`'s direct-session auth
            // branch (no scenarioId/accessVersion): the runner authenticates as
            // the run launcher, who owns every swarm session row, and each
            // snapshot carries its originating `serverId`. Without this the
            // Swarms session viewers have no `sharedChatWidgetSnapshots` rows
            // and MCP App tool calls collapse to plain pills. Best-effort — the
            // helper logs and swallows every failure.
            onTurnPersisted: async ({ messages, manager }) => {
              await captureAndPersistWidgetSnapshotsForSession({
                messages,
                mcpClientManager: manager,
                convexAuthToken: sessionBearer,
                chatSessionId,
                capturedToolCallIds: capturedWidgetToolCallIds,
              });
            },
          });
            } finally { await localResources?.cleanup(); }
          };
          const sessionResult = await runSession();
          const {
            errorMessage,
            errorReason,
            errorRefusal,
            authorizationServerStatus,
          } = sessionResult;
          // A busy reservation that ran out its retries is a wait however the
          // backend words it. The core folds a failure into `rate_limited` by
          // its words (`spend`, `cap`, ...), and the current sentence ("spending
          // capacity") has none of them, so it came back `failed` and never
          // reached the target stop below. The code is structural, as a hold's is.
          // A session cancelled by the run stop or its credit-funded stop is
          // an abort artifact whatever its last refusal was, and is
          // reclassified below. Sponsored siblings can still run after a
          // credit-funded stop, so read this attempt's signal.
          const outcome =
            sessionResult.outcome === "failed" &&
            !attemptSignal.aborted &&
            isBusyReservation(errorRefusal?.code)
              ? "rate_limited"
              : sessionResult.outcome;

          // The core has persisted its partial transcript before returning.
          // Convex already settled the attempts; do not replace that outcome
          // in the live stream with an artifact of aborting this session.
          if (stoppedByBackend) return;

          // Report the terminal with the SAME chatSessionId ONLY after the
          // transcript is persisted. Best-effort: a terminal write failure is
          // logged and the host loop continues.
          //
          // Spend-cap abort reclassification: when the org spend cap tripped on
          // ANOTHER host, `runStop.abort()` cancels THIS host's in-flight turns and
          // the shared core returns `outcome: "failed"` — an abort artifact, not a
          // genuine session failure. Report those as the run-level terminal
          // (`rate_limited` / `spend_cap_exceeded`) so a cap breach isn't miscounted
          // as a generic `session_failed`. A session that genuinely SUCCEEDED, or
          // failed for its OWN reason before the cap (i.e. it returned while the
          // run-stop signal was NOT yet aborted), keeps its real outcome — we only
          // reclassify a `failed` outcome whose turns were actually cancelled by the
          // run-stop (`sessionSignal.aborted`).
          const abortedBySpendCap =
            !sponsored &&
            spendCapTripped &&
            outcome === "failed" &&
            attemptSignal.aborted;
          // The run clock is the same kind of abort artifact as the spend cap,
          // and needs the same reclassification here rather than only at the
          // run-level finalize.
          //
          // `runDeadline` aborts `sessionSignal`, the in-flight session unwinds
          // and returns `outcome: "failed"`, and `terminalForOutcome` maps that
          // to a generic `session_failed` BEFORE `reportAttempt` writes it. The
          // finalizer added alongside this can only reach attempts that are
          // still `pending` or `running` — it cannot rewrite one that already
          // reached a terminal. So without this arm, the very sessions the run
          // budget stopped are the ones recorded as ordinary failures, and a
          // run that ran out of clock looks like a run whose sessions broke.
          const abortedByRunDeadline =
            outcome === "failed" &&
            attemptSignal.aborted &&
            runDeadline.firedClock() === "run";
          const terminal: ReturnType<typeof terminalForOutcome> = abortedBySpendCap
            ? {
                status: "rate_limited" as SwarmAttemptStatus,
                errorCode: "spend_cap_exceeded",
                ...(spendCapMessage
                  ? {
                      errorMessage: spendCapMessage.slice(
                        0,
                        MAX_ATTEMPT_ERROR_CHARS,
                      ),
                    }
                  : {}),
                ...(spendCapRecovery ? { recovery: spendCapRecovery } : {}),
              }
            : abortedByRunDeadline
              ? {
                  status: "failed" as SwarmAttemptStatus,
                  errorCode: "run_timeout",
                  errorMessage:
                    `Run exceeded its ${budgets.runTimeoutMs}ms budget`.slice(
                      0,
                      MAX_ATTEMPT_ERROR_CHARS,
                    ),
                }
              : terminalForOutcome(
                  outcome,
                  errorMessage,
                  errorReason,
                  errorRefusal,
                );
          emit({
            type: "attempt_status",
            status: terminal.status,
            ...(terminal.errorMessage
              ? { errorMessage: terminal.errorMessage }
              : {}),
            // The humanized message has dropped the code; the run screen reads
            // a busy reservation or an account limit by it before the row lands.
            ...(terminal.errorCode ? { errorCode: terminal.errorCode } : {}),
            ...(terminal.recovery ? { recovery: terminal.recovery } : {}),
          });
          try {
            await reportRunAttempt(convexHttpUrl, bearer, {
              projectId,
              runId,
              hostId,
              ...(targetId ? { targetId } : {}),
              sessionIdx,
              status: terminal.status,
              chatSessionId,
              ...(terminal.errorCode ? { errorCode: terminal.errorCode } : {}),
              ...(terminal.errorMessage
                ? { errorMessage: terminal.errorMessage }
                : {}),
              ...(terminal.recovery ? { recovery: terminal.recovery } : {}),
            });
          } catch (err) {
            logEvent("attempt.report_failed", {
              runId,
              hostId,
              targetId,
              sessionIdx,
              status: terminal.status,
            });
            logger.error(
              "[swarm.runner] terminal attempt report failed",
              err,
              {
                runId,
                hostId,
                targetId,
                sessionIdx,
                status: terminal.status,
              },
            );
          }

          // Deterministic rubric grading, AWAITED and non-fatal.
          //
          // Awaited, not fire-and-forget: the claim has to be durable before
          // this attempt's slot is reused, so a crash leaves a visible
          // `pending` rather than nothing. Non-fatal: a grading failure is
          // recorded on the session and never touches the attempt or the host
          // loop — the run's job is producing sessions, not grading them.
          //
          // Runs for BOTH `succeeded` and `failed` terminals. A failed session
          // is exactly where "no tool errors" and "fewer than N turns" earn
          // their keep; grading only the happy path would blind the scorecard
          // to the sessions worth looking at. Skipped only when the run has no
          // rubric or when there is no session to read a transcript from —
          // The claim refuses empty transcripts; mid-conversation rate limits still grade.
          if (hasRubric) {
            try {
              const graded = await runSwarmChecks({
                convexHttpUrl,
                bearer,
                projectId,
                runId,
                chatSessionId,
                // DELIBERATELY not `sessionSignal`. That signal aborts on
                // shutdown and on an org spend-cap trip anywhere in the run —
                // both of which can already be set by the time this line is
                // reached, since the session has finished and its terminal is
                // reported. Passing it would abort the CLAIM, leaving no
                // `pending` stamp at all, and a session with no stamp reads
                // downstream as "this run had no rubric". Grading is bounded by
                // its own per-request timeout, so an unsignalled call cannot
                // hold shutdown open.
              });
              if (graded.status === "failed") {
                logger.warn("[swarm.runner] rubric grading failed", {
                  runId,
                  hostId,
                  targetId,
                  sessionIdx,
                  error: graded.error,
                });
              }
            } catch (err) {
              logEvent("attempt.checks_failed", {
                runId,
                hostId,
                targetId,
                sessionIdx,
              });
              logger.error("[swarm.runner] rubric grading threw", err, {
                runId,
                hostId,
                targetId,
                sessionIdx,
              });
            }
          }

          logEvent("attempt.finish", {
            runId,
            hostId,
            targetId,
            sessionIdx,
            status: terminal.status,
            durationMs: Date.now() - attemptStartedAt,
            modelSource: modelId,
          });

          // An account-wide denial arrives under EITHER terminal: only the
          // `*_rate_limit` codes carry wording `classifyTurnFailure` folds into
          // `rate_limited`, so `wallet_locked` and the billing codes land in
          // `failed` and would never reach the whole-run stop below.
          //
          // A SPONSORED conversation is exempt from all of this. MCPJam's
          // platform budget pays for it, so an organization cap says nothing
          // about it, and its own limit (platform capacity) is a sponsored-only
          // stop: the credit-funded conversations of the same run carry on.
          // A sign-in to the server that will be refused again (see the target
          // stop below). Read before the sponsored branch, which otherwise
          // moves on to the next conversation and signs in again.
          const standingSignInFailure =
            terminal.status === "failed" &&
            isStandingXaaFailure(
              terminal.errorCode,
              authorizationServerStatus,
            );
          if (sponsored) {
            const platform = sponsoredPlatformFailure({
              code: errorReason,
              message: errorMessage,
            });
            if (platform?.code === "platform_capacity" && !sponsoredStop) {
              sponsoredStop = platform;
              logEvent("run.sponsored_capacity_stop", {
                runId,
                hostId,
                targetId,
                sessionIdx,
              });
            }
            if (platform?.code === "swarm_sponsorship_rejected") {
              targetSponsorshipRejected = true;
              await finalizeTargetAttempts(
                {
                  convexHttpUrl, bearer, projectId, runId, target,
                  fundingScope: "sponsored",
                },
                {
                  terminalStatus: "failed",
                  errorCode: platform.code,
                  errorMessage: unstartedSponsoredStopMessage(platform),
                },
              );
            }
            // A platform limit or an org cap says nothing about this target's
            // provider. A PROVIDER rate limit does: fall through to the same
            // per-target short-circuit a credit-funded conversation gets, so
            // the target's later conversations stop hammering the provider.
            if (
              !standingSignInFailure &&
              (platform ||
                outcome !== "rate_limited" ||
                classifyRateLimit(errorMessage, errorRefusal) ===
                  "org_spend_cap")
            ) {
              continue;
            }
          }
          // An external-account target's own spend or credit wording is its
          // vendor's, never MCPJam's limit: there only MCPJam's own refusal
          // (its simulated user's calls), by its code or in its own words,
          // stops the run.
          const mcpjamRefusal =
            !externalAccount ||
            isAccountLimit(errorMessage, errorReason) ||
            MCPJAM_LIMIT_PHRASES.some((phrase) =>
              phrase.test(errorMessage ?? ""),
            );
          const accountLimitFailure =
            outcome === "failed" &&
            !abortedBySpendCap &&
            mcpjamRefusal &&
            (isAccountLimit(errorMessage, errorReason) ||
              isCreditExhaustion({ message: errorMessage, code: errorReason }));
          if (outcome === "rate_limited" || accountLimitFailure) {
            const cause = classifyRateLimit(errorMessage, errorRefusal);
            if (cause === "org_spend_cap" && mcpjamRefusal) {
              // WHOLE-RUN stop: halt all hosts + cancel in-flight turns. The
              // finalize sweep runs once the pool drains.
              spendCapTripped = true;
              // Humanized at assignment: this string reaches BOTH the
              // per-attempt terminal and the whole-run finalize sweep, and
              // `classifyRateLimit` above has already read the raw form.
              spendCapMessage = errorMessage
                ? humanizeSwarmAttemptErrorMessage(errorMessage)
                : undefined;
              spendCapRecovery = errorMessage
                ? humanizeSwarmAttemptError(errorMessage).recovery
                : undefined;
              // Stops only credit-funded conversations when the run has
              // sponsored ones still to run; otherwise the whole run, as ever.
              if (runHasSponsored) creditStop.abort();
              else runStop.abort();
              logEvent("run.spend_cap_short_circuit", {
                stopReason: isCreditExhaustion({ message: errorMessage, code: errorReason }) ? "credits_exhausted" : "organization_usage_limit",
                scopedToCredits: runHasSponsored,
                runId,
                hostId,
                targetId,
                sessionIdx,
              });
              // With sponsored conversations still to run, later sessions of
              // this target keep going: `canStart` skips the credit-funded
              // ones and lets the sponsored ones through.
              if (runHasSponsored) continue;
              return;
            }
            // PROVIDER rate-limit: stop THIS target's remaining sessions and mark
            // them rate_limited. Other targets keep running.
            logEvent("target.rate_limit_short_circuit", {
              runId,
              hostId,
              targetId,
              fromSessionIdx: sessionIdx + 1,
              remaining: sessionsPerTarget - (sessionIdx + 1),
            });
            const transient =
              cause === "transient_capacity"
                ? transientStop(errorMessage, errorRefusal)
                : undefined;
            await markRemainingTargetAttemptsRateLimited(
              {
                convexHttpUrl,
                bearer,
                projectId,
                runId,
                target,
                skip: (idx) => isSponsored(target, idx),
                reportAttemptFn: reportRunAttempt,
              },
              sessionIdx + 1,
              sessionsPerTarget,
              transient,
            );
            // The sponsored remainder is closed through the backend's terminal
            // path instead (claiming it would spend the allowance), so it ends
            // with the provider's limit and its slots go back. A wait stores
            // the same code and sentence here as on the sessions above.
            if (targetHasSponsored(target)) {
              await finalizeTargetAttempts(
                {
                  convexHttpUrl,
                  bearer,
                  projectId,
                  runId,
                  target,
                  fundingScope: "sponsored",
                },
                {
                  terminalStatus: "rate_limited",
                  errorCode: transient ? transient.code : "rate_limited",
                  ...(transient ? { errorMessage: transient.message } : {}),
                },
              );
            }
            return;
          }
          // The server's enterprise sign-in (XAA) was refused. Every later
          // session of this target signs in to the same authorization server
          // and would be refused the same way (or throttled for asking again),
          // so stop THIS target and close its remaining sessions with the same
          // reason and sentence. Other targets keep running. A failure that may
          // clear on the next try (a timeout, an unclassified handshake, an
          // expired sign-in) stops nothing: see `isStandingXaaFailure`.
          if (standingSignInFailure && terminal.errorCode) {
            logEvent("target.sign_in_short_circuit", {
              runId,
              hostId,
              targetId,
              reason: terminal.errorCode,
              fromSessionIdx: sessionIdx + 1,
              remaining: sessionsPerTarget - (sessionIdx + 1),
            });
            await markRemainingTargetAttemptsFailed(
              {
                convexHttpUrl,
                bearer,
                projectId,
                runId,
                target,
                skip: (idx) => isSponsored(target, idx),
                reportAttemptFn: reportRunAttempt,
              },
              sessionIdx + 1,
              sessionsPerTarget,
              terminal.errorCode,
              terminal.errorMessage,
              true,
            );
            if (targetHasSponsored(target)) {
              await finalizeTargetAttempts(
                {
                  convexHttpUrl,
                  bearer,
                  projectId,
                  runId,
                  target,
                  fundingScope: "sponsored",
                },
                {
                  terminalStatus: "failed",
                  errorCode: terminal.errorCode,
                  ...(terminal.errorMessage
                    ? { errorMessage: terminal.errorMessage }
                    : {}),
                },
              );
            }
            return;
          }
        } finally {
          // Release the attempt's box on EVERY exit — success, session error,
          // an early `return` from a rate-limit short-circuit, and a run-level
          // abort. A leaked box costs money until the GC cron reaps it, so
          // this must not be conditional on how the session ended.
          if (attemptSandbox) {
            // The recording FIRST: it lives on that box, and after the release
            // there is nothing left to read. Bounded and total — a daemon that
            // has gone away, a read that hangs, an SDK that throws all answer
            // `null` inside the deadline. A no-op (and no network at all) for
            // an attempt that never touched a browser.
            //
            // WRAPPED ANYWAY. Both the collector and the outbox promise never
            // to throw, and the release must not DEPEND on either promise: a
            // box that outlives its attempt costs money until the GC cron
            // reaps it, and no video is ever worth that.
            try {
              const recording = await collectHostedRecordingBeforeRelease(
                attemptSandbox.browserBinding?.sandboxRowId ??
                  attemptSandbox.sandboxRowId,
              );
              if (recording) {
                // Through the SAME outbox the local harness's replay uses:
                // `stageVideo` uploads and holds the blob id, and the flush
                // below attaches it — riding an artifact write if one is left,
                // or going as a video-only write if not.
                //
                // PRECEDENCE, and it is the same one evals state explicitly:
                // the local harness wins. `stageVideo` is first-write-wins and
                // the session core has already staged its `.webm` by the time
                // this `finally` runs, so an attempt that produced both keeps
                // the local recording and this call no-ops. That ordering is
                // load-bearing rather than incidental — `videoBlobId` is
                // first-write-wins on the backend too, so two videos racing
                // would otherwise be decided by network timing.
                await browserArtifacts.stageVideo(recording.bytes, {
                  mime: recording.mime,
                  meta: {
                    source: "hosted",
                    fps: recording.fps,
                    durationMs: recording.durationMs,
                    distinctFrames: recording.distinctFrames,
                    truncated: recording.truncated,
                  },
                });
                // BOUNDED, like the session core's own terminal flush.
                // `ConvexHttpClient.mutation` carries no timeout, and this sits
                // in the `finally` that must reach `releaseAttemptSandbox` — a
                // hung attach would hold a paid box open indefinitely, which is
                // exactly the cost the release exists to avoid.
                await withArtifactFlushDeadline(browserArtifacts.flush());
              }
            } catch (err) {
              logger.warn("[swarm.runner] hosted recording not collected", {
                runId,
                sandboxRowId: attemptSandbox.sandboxRowId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            // Stops the turn heartbeat, then releases the box.
            await attemptSandbox.release();
          }
        }
        } finally { releaseLocalSlot?.(); webSession?.lease.release(); }
      }
    } catch (err) {
      // A worker-level throw (a model-less pinned spec whose modelId can't
      // resolve, or a pinned-skill body that could not be fetched/verified)
      // must NOT abort the pool or leave this target's attempts dangling.
      // Finalize this target's not-yet-terminal attempts (`[sessionIdx..N)` —
      // the in-flight claim, if any, plus every never-claimed pending) as
      // `failed` and let the OTHER workers keep running (the pool continues;
      // the run ends consistently). Best-effort; the stale-run cron backstops
      // anything missed.
      //
      // EXCEPT on abort: a shutdown/cancel or spend-cap short-circuit can
      // cancel an in-flight pinned-skill prefetch, which throws here for a
      // reason that is NOT this target's fault. Claiming those attempts
      // `host_worker_failed` would out-race the run-level finalizer and stamp
      // a misleading terminal on a cancelled run. Leave them `pending` and let
      // `finalizeRun` (or the spend-cap path) classify them — the same
      // reasoning as the `stopScheduling()` early return in the session loop.
      const slotWaitExhaustedOnRunTimeout =
        err instanceof SwarmSetupError &&
        err.partial.reason === "queue_wait_exhausted" &&
        runDeadline.firedClock() === "run" &&
        !abortSignal?.aborted;
      if (targetSignal.aborted && !slotWaitExhaustedOnRunTimeout) {
        logEvent("target.worker_aborted", {
          runId,
          hostId,
          targetId,
          sessionIdx,
        });
        logger.info(
          "[swarm.runner] target worker aborted; leaving attempts for run-level finalize",
          {
            runId,
            hostId,
            targetId,
            sessionIdx,
            error: err instanceof Error ? err.message : String(err),
          },
        );
        return;
      }
      logEvent("target.worker_failed", { runId, hostId, targetId, sessionIdx });
      const failureContext = {
        runId,
        hostId,
        targetId,
        sessionIdx,
        setupReason:
          err instanceof SwarmSetupError ? err.partial.reason : undefined,
      };
      // No web account left is the accounts' state, not a fault here.
      const webAccountFailure =
        err instanceof WebAccountUnavailableError ? err.message : undefined;
      // A setup stopped by the user's own server or its configuration (a
      // refused connection, an unknown host) is theirs to fix; it fails the
      // target the same way but is not an MCPJam error to page on. The origin
      // is trusted only for a failure from the target's servers: the same
      // refused connection from a Convex lookup, or a 401 on a credential
      // MCPJam pays for in the model call, is ours.
      const described =
        err instanceof SwarmSetupError && err.fromTargetServer
          ? describeError(err.cause)
          : undefined;
      const causeOrigin = described ? originOf(described) : undefined;
      if (webAccountFailure) {
        logger.warn("[swarm.runner] no web account left for this target; finalizing its attempts", {
          runId,
          hostId,
          targetId,
          sessionIdx,
        });
      } else if (
        causeOrigin === "user_server" ||
        causeOrigin === "user_config"
      ) {
        // The slug keeps a wrong downgrade findable in Axiom once it is off
        // Sentry.
        logger.warn(
          "[swarm.runner] target worker failed; finalizing its attempts",
          { ...failureContext, slug: described?.slug },
        );
      } else {
        logger.error(
          "[swarm.runner] target worker failed; finalizing its attempts",
          err,
          failureContext,
        );
      }
      // Finalize this target's not-yet-terminal attempts `[sessionIdx..N)`: the
      // sweep re-claims the in-flight attempt (if the throw landed after a
      // claim; an idempotent re-claim with the same chatSessionId) and every
      // never-claimed pending, reporting each `failed`.
      //
      // Always re-resolve before cleanup: `bearer` may have expired during a
      // long setup or slot wait. Fall back to the prior `bearer` on a transient
      // mint error; if neither is available, log rather than throwing out of
      // the catch (which would take down the worker and run-level finalize).
      const cleanupBearer =
        (await getBearer().catch(() => undefined)) ?? bearer;
      if (!cleanupBearer) {
        logger.error(
          "[swarm.runner] no credential to finalize this target's attempts; leaving them for the stale-run sweep",
          undefined,
          { runId, hostId, targetId, sessionIdx },
        );
        return;
      }
      // A sponsored setup that the PLATFORM refused is not missing
      // prerequisites. Its sponsored attempts are left pending (never claimed,
      // so the backend refunds them) for the run-level finalize to close as a
      // platform problem; credit-funded attempts of the same target cannot run
      // without the setup and fail as before.
      const platformFailure =
        err instanceof SwarmSetupError ? err.platformFailure : undefined;
      if (platformFailure?.code === "platform_capacity" && !sponsoredStop)
        sponsoredStop = platformFailure;
      // A setup turn that could not sign in to the server is that sign-in
      // failure, not missing prerequisites: it keeps the reason and the
      // sentence the sessions themselves would have stored.
      const signInFailure =
        err instanceof SwarmSetupError
          ? xaaConnectFailureReasonOf(err.cause)
          : undefined;
      const causeMessage =
        signInFailure && err instanceof SwarmSetupError
          ? (err.cause as { message?: unknown }).message
          : undefined;
      const signInMessage =
        typeof causeMessage === "string" && causeMessage.trim()
          ? humanizeSwarmAttemptErrorMessage(causeMessage)
          : undefined;
      const failureMessage =
        webAccountFailure ??
        signInMessage ??
        (err instanceof SwarmSetupError && !signInFailure
          ? setupFailureMessage(
              err.partial,
              err.platformFailure,
              opts.swarmMcpTraffic?.requestsPerMinute,
            )
          : undefined);
      const failureCode = webAccountFailure
        ? "web_account_unavailable"
        : (signInFailure ??
          (err instanceof SwarmSetupError
            ? "prerequisites_unavailable"
            : "host_worker_failed"));
      // Sponsored conversations are never claimed here: claiming one counts as
      // execution and would spend the allowance for a conversation that never
      // ran. They are closed below instead.
      await markRemainingTargetAttemptsFailed(
        {
          convexHttpUrl,
          bearer: cleanupBearer,
          projectId,
          runId,
          target,
          skip: (idx: number) => isSponsored(target, idx),
          reportAttemptFn: reportRunAttempt,
        },
        sessionIdx,
        sessionsPerTarget,
        failureCode,
        failureMessage,
        // Before this runner's claim (waiting for a web account, say), an
        // attempt whose claim doesn't apply is another runner's, with its own
        // terminal. After it, the in-flight attempt is this runner's, and its
        // re-claim doesn't apply either.
        !claimedSessionIdx,
      );
      // Capacity leaves them for the run-level finalize. A sponsorship refusal
      // closes only this target, preserving healthy targets. Other failures close this target's
      // sponsored conversations now, with this failure's reason, and the ones
      // that never started go back to the allowance.
      if (
        platformFailure?.code !== "platform_capacity" &&
        targetHasSponsored(target)
      ) {
        await finalizeTargetAttempts(
          {
            convexHttpUrl,
            bearer: cleanupBearer,
            projectId,
            runId,
            target,
            fundingScope: "sponsored",
          },
          platformFailure
            ? {
                terminalStatus: "failed",
                errorCode: platformFailure.code,
                errorMessage: unstartedSponsoredStopMessage(platformFailure),
              }
            : {
                terminalStatus: "failed",
                errorCode: failureCode,
                ...(failureMessage ? { errorMessage: failureMessage } : {}),
              },
        );
      }
    }
  };

  try {
    // Bounded worker pool: a shared target queue drained by
    // ≤MAX_CONCURRENT_TARGETS workers. Each worker pulls the next target, runs
    // it to completion (or its per-target short-circuit), then pulls the next —
    // so no more than N targets are ever active at once, and a slow target
    // doesn't block others.
    const targetQueue = [...hosts];
    const workerCount = Math.min(MAX_CONCURRENT_TARGETS, targetQueue.length);
    const worker = async (): Promise<void> => {
      while (!stopScheduling()) {
        const target = targetQueue.shift();
        if (!target) return;
        await runTarget(target);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    // Run-level finalize of any still-pending attempts.
    //
    // Run-LEVEL: every target has already finished, so the last per-session
    // mint could be arbitrarily old. Re-resolve, or a long run's cleanup fails
    // exactly when it is needed.
    //
    // A mint failure here must not be silent. Resolving inline in the argument
    // list would throw into the outer catch, which logs "journey run failed" —
    // true but useless, since the actual event is that a spend-cap or shutdown
    // finalize never ran and the attempts are still `pending`. Naming it makes
    // the operational signal match what happened.
    const spendCapTerminal = spendCapTripped
      ? {
          terminalStatus: "rate_limited" as const,
          errorCode: "spend_cap_exceeded",
          errorMessage: spendCapMessage,
          ...(spendCapRecovery ? { recovery: spendCapRecovery } : {}),
        }
      : undefined;
    // What sweeps everything the spend cap did not. Without sponsored
    // conversations the spend cap IS the whole-run stop and nothing follows it.
    const restTerminal =
      spendCapTripped && !runHasSponsored
        ? undefined
        : abortSignal?.aborted
          ? { errorCode: "runner_shutdown" }
          : // The run's own clock is a run TERMINAL, exactly like the other
            // two. Without this arm a deadline-only stop finalizes nothing:
            // every attempt that never started stays `pending` until the
            // backend's stale-run cron, and the ones the deadline aborted are
            // recorded as ordinary session failures — a run that ran out of
            // budget looking like a run whose sessions went wrong.
            runDeadline.firedClock() === "run"
            ? {
                errorCode: "run_timeout",
                errorMessage: `Run exceeded its ${budgets.runTimeoutMs}ms budget`,
              }
            : // Sponsored conversations the platform could not start: closed
              // as failed with the platform reason (the backend refunds the
              // never-started ones). Every worker has finished, so these never
              // ran, and the sentence says nothing was charged for them.
              sponsoredStop
              ? {
                  terminalStatus: "failed" as const,
                  errorCode: sponsoredStop.code,
                  errorMessage: unstartedSponsoredStopMessage(sponsoredStop),
                }
              : undefined;
    // The platform stop is the run's terminal only when nothing else is: a
    // shutdown or the run clock sweeps whatever is left, whoever funded it.
    // Alone, it closes the SPONSORED conversations it could not start. A
    // credit-funded attempt can still be pending or running here after a
    // best-effort failure (a claim or a terminal write that did not land), and
    // closing it with the sponsored reason would mislabel it; the stale-run
    // sweep backstops it, exactly as it did before sponsorship existed.
    const restIsPlatformStop =
      restTerminal !== undefined &&
      !abortSignal?.aborted &&
      runDeadline.firedClock() !== "run";
    const finalizeCalls: Array<{
      terminal: NonNullable<typeof spendCapTerminal | typeof restTerminal>;
      fundingScope?: "credits" | "sponsored";
    }> = [
      ...(spendCapTerminal
        ? [
            {
              terminal: spendCapTerminal,
              // The spend cap stops credit-funded conversations only: leave
              // the sponsored ones for their own sweep below.
              ...(runHasSponsored ? { fundingScope: "credits" as const } : {}),
            },
          ]
        : []),
      ...(restTerminal
        ? [
            {
              terminal: restTerminal,
              ...(restIsPlatformStop
                ? { fundingScope: "sponsored" as const }
                : {}),
            },
          ]
        : []),
    ];
    if (finalizeCalls.length > 0 && !stoppedByBackend) {
      const finalizeBearer = await getBearer().catch((error: unknown) => {
        logger.error(
          "[swarm.runner] could not mint a credential for the run-level finalize; attempts stay pending for the stale-run sweep",
          error,
          { runId, reason: finalizeCalls[0]!.terminal.errorCode },
        );
        return undefined;
      });
      if (finalizeBearer) {
        for (const call of finalizeCalls) {
          await finalizeRun(
            { convexHttpUrl, bearer: finalizeBearer, projectId, runId },
            {
              ...call.terminal,
              ...(call.fundingScope ? { fundingScope: call.fundingScope } : {}),
            },
          );
        }
      }
    }
  } catch (error) {
    // Defensive: per-host/per-session work is already guarded, so this only
    // catches unexpected pool/heartbeat-adjacent failures.
    logger.error("[swarm.runner] journey run failed", error, { runId });
  } finally {
    heartbeatActive = false;
    clearInterval(heartbeat);
    sessionSignals.dispose();
    creditSignals.dispose();
    // `sessionSignals.dispose()` releases the COMPOSITION; the deadline owns
    // its own timer and its own listener on the caller's signal, and those
    // stay armed until the (possibly two-hour) budget expires unless it is
    // disposed too.
    runDeadline.dispose();
    logEvent("run.finish", {
      runId,
      targetCount: hosts.length,
      durationMs: Date.now() - runStartedAt,
      spendCapTripped,
      sponsoredConversations: (opts.sessionFunding ?? []).filter(
        (entry) => entry.funding === "starter",
      ).length,
      sponsoredStopped: sponsoredStop !== undefined,
      aborted: abortSignal?.aborted === true,
    });
  }
}

/**
 * Resolve a target's pinned skills, bodies fetched (Project Environments, D3).
 *
 * Returns `undefined` for a legacy host target (live whole-pool semantics
 * downstream) and the authoritative frozen set — possibly EMPTY, meaning
 * deliberately skill-less — for an env-based target. Env-ness keys on the
 * first-class `environmentRef` (the opaque `targetId` is never parsed);
 * a `pinnedSkills` array on ANY target is also treated as authoritative.
 *
 * FAIL-CLOSED cases (throw → the worker-catch finalizes the target `failed`):
 *   - a pinned entry's body can't be fetched (persistent network/5xx), 404s,
 *     or fails hash verification — never a silent skill-less run;
 *   - the snapshot carries a non-empty host `skillSelection` but the pinned
 *     union carries NO channel provenance (pre-P0.2 backend), carries no
 *     `host`-tagged entry at all, or (when every entry is id-identified) omits
 *     one of the selected skill ids — each would silently drop part or all of
 *     the host skill channel;
 *   - a target with pinned metadata but no `targetId` (backend invariant
 *     violation — the fetch route requires it).
 *
 * Bodies are content-addressed and cached process-wide (`pinned-skill-cache`),
 * a captured server skill's by its server and URI too, with in-flight
 * coalescing across targets and bounded retries.
 */
async function resolveTargetPinnedSkills(args: {
  target: PinnedHostExecutionSpec;
  projectId: string;
  runId: string;
  convexHttpUrl: string;
  bearer: string;
  signal?: AbortSignal;
}): Promise<PinnedSkillSource | undefined> {
  const { target, projectId, runId, convexHttpUrl, bearer, signal } = args;
  const isEnvTarget = Boolean(target.environmentRef);
  if (!isEnvTarget && target.pinnedSkills === undefined) {
    return undefined; // legacy live-pool semantics
  }
  const meta: PinnedSkillMeta[] = target.pinnedSkills ?? [];

  // P0.2 guard: a host-carried skillSelection MUST be represented in the
  // pinned union (per-entry `channels` provenance proves the union is the
  // authoritative two-channel composition). Never silently ignore it.
  const hostSelection = target.skillSelection;
  const hostWantsSkills =
    !!hostSelection &&
    Array.isArray(hostSelection.skillIds) &&
    hostSelection.skillIds.length > 0;
  const unionIsAuthoritative = meta.some(
    (m) => Array.isArray(m.channels) && m.channels.length > 0,
  );
  if (hostWantsSkills && !unionIsAuthoritative) {
    throw new Error(
      "Snapshot target carries a host skillSelection but its pinnedSkills " +
        "union has no channel provenance (pre-P0.2 backend) — refusing to run " +
        "with a silently dropped host skill channel",
    );
  }
  // Provenance EXISTING is not the same as the host channel being present: a
  // union tagged entirely `['environment']` also passes the check above while
  // dropping every host skill. Require an actual host-channel entry.
  if (hostWantsSkills && !meta.some((m) => m.channels?.includes("host"))) {
    throw new Error(
      "Snapshot target carries a host skillSelection but no pinned entry is " +
        "tagged with the `host` channel — refusing to run with a silently " +
        "dropped host skill channel",
    );
  }
  // Stronger check when the union is fully identified: every host-selected id
  // must appear. `skillId` is OPTIONAL (a snapshot survives the underlying
  // skill being hard-deleted, and the join key is `contentHash`), so only
  // assert this when EVERY entry carries one — otherwise an absent id is
  // indistinguishable from a dropped one and we'd fail closed on a legitimate
  // historical snapshot.
  if (hostWantsSkills && meta.length > 0 && meta.every((m) => !!m.skillId)) {
    const pinnedSkillIds = new Set(meta.map((m) => m.skillId));
    const missing = hostSelection!.skillIds.filter(
      (id) => !pinnedSkillIds.has(id),
    );
    if (missing.length > 0) {
      throw new Error(
        `Snapshot target's host skillSelection is not represented in its ` +
          `pinnedSkills union (missing ${missing.length} of ${
            hostSelection!.skillIds.length
          }) — refusing to run with a partially dropped host skill channel`,
      );
    }
  }

  // Env targets MUST carry a targetId for per-target claim/report attribution,
  // even when they pin NO skills — otherwise the target reaches attempt claim
  // with host-only identity and is misattributed (or rejected by the
  // target-aware backend). Enforce before the skill-less early return; legacy
  // host-only targets legitimately omit it.
  if (isEnvTarget && !target.targetId) {
    throw new Error(
      "Environment snapshot target has no targetId — refusing to run with " +
        "host-only identity (per-target attribution would be lost)",
    );
  }

  const frozen = (skills: FetchedTargetSkill[]) =>
    buildTargetSkillSource({
      skills,
      pluginVersions: target.pluginVersions ?? [],
      serverIds: target.serverIds,
      signal,
    });
  if (meta.length === 0) return frozen([]);
  const targetId = target.targetId;
  if (!targetId) {
    throw new Error(
      "Snapshot target has pinned skills but no targetId — cannot fetch pinned bodies",
    );
  }

  const fetched: FetchedTargetSkill[] = [];
  for (const entry of meta) {
    // A captured server skill is named by its server and URI as well: another
    // server's identical skill shares its hash.
    const serverSkill =
      entry.serverId !== undefined && entry.skillUri !== undefined
        ? { serverId: entry.serverId, skillUri: entry.skillUri }
        : undefined;
    const artifact = await resolvePinnedSkillCached({
      projectId,
      contentHash: entry.contentHash,
      aggregateHash: entry.aggregateHash,
      ...(serverSkill ? { serverSkill } : {}),
      // Caller-agnostic: the shared fetch keeps only its own request timeout, so
      // this run's cancellation can't fail another run coalesced on the same
      // body. THIS caller's `signal` detaches its own await below instead.
      fetcher: () =>
        fetchPinnedSkill(convexHttpUrl, bearer, {
          projectId,
          runId,
          targetId,
          contentHash: entry.contentHash,
          ...(serverSkill ? { serverSkill } : {}),
        }),
      ...(signal ? { signal } : {}),
    });
    // Preserve the snapshot's channel provenance when the served artifact
    // doesn't carry it (the cache is keyed by content, not by target). A
    // captured server skill's `mcp-server` is not one of the copy's channels;
    // nothing on the box reads the value.
    fetched.push({
      row: entry,
      copy: {
        ...artifact,
        ...(artifact.channels === undefined && entry.channels !== undefined
          ? {
              channels: entry.channels.filter(
                (channel): channel is "host" | "environment" | "plugin" =>
                  channel !== "mcp-server",
              ),
            }
          : {}),
      },
    });
  }
  return frozen(fetched);
}

/**
 * Close one funding scope of a target's conversations that have not reached a
 * terminal state, through the backend's own terminal path (`finalize-pending`
 * scoped to the target).
 *
 * SPONSORED conversations cannot be closed the way a credit-funded one is,
 * which is walked through the claim (`running`) and then its terminal: for a
 * sponsored one that claim counts as execution and spends the launcher's
 * allowance, and the backend refuses a terminal report on a pending attempt.
 * Close one target's conversations, optionally scoped by funding. Unstarted
 * sponsored conversations return their slots. The stale-run sweep is the
 * backstop if this write fails.
 */
async function finalizeTargetAttempts(
  ctx: {
    convexHttpUrl: string;
    bearer: string;
    projectId: string;
    runId: string;
    target: PinnedHostExecutionSpec;
    fundingScope?: "sponsored" | "credits";
  },
  terminal: {
    terminalStatus: "failed" | "rate_limited";
    errorCode: string;
    errorMessage?: string;
  },
): Promise<void> {
  const { convexHttpUrl, bearer, projectId, runId, target, fundingScope } = ctx;
  if (!target.targetId) return;
  try {
    await finalizePendingAttempts(convexHttpUrl, bearer, {
      projectId,
      runId,
      terminalStatus: terminal.terminalStatus,
      errorCode: terminal.errorCode,
      ...(terminal.errorMessage
        ? { errorMessage: terminal.errorMessage }
        : {}),
      fundingScope,
      targetId: target.targetId,
    });
  } catch (err) {
    logger.warn(
      "[swarm.runner] failed to close a target's attempts; leaving them for the stale-run sweep",
      {
        runId,
        hostId: target.hostId,
        targetId: target.targetId,
        fundingScope,
        error: err instanceof Error ? err.message : String(err),
      },
    );
  }
}

/**
 * Mark a rate-limited target's remaining `pending` attempts (`[fromIdx, toIdx)`)
 * as `rate_limited`. The backend `finalize-pending` is whole-run scoped (no
 * target dimension), so we walk the target's own attempts via the reportAttempt
 * state machine: claim (`running` + the deterministic chatSessionId) then
 * report the terminal. Entirely best-effort — a failure here is logged and the
 * sweep continues; the backend stale-run cron backstops anything missed.
 */
async function markRemainingTargetAttemptsRateLimited(
  ctx: {
    convexHttpUrl: string;
    bearer: string;
    projectId: string;
    runId: string;
    target: PinnedHostExecutionSpec;
    /** Conversations to leave alone (sponsored ones under a credit-side stop). */
    skip?: (sessionIdx: number) => boolean;
    reportAttemptFn: typeof reportAttempt;
  },
  fromIdx: number,
  toIdx: number,
  transient?: { code: string; message: string },
): Promise<void> {
  const { convexHttpUrl, bearer, projectId, runId, target, reportAttemptFn } = ctx;
  const { hostId, targetId } = target;
  for (let sessionIdx = fromIdx; sessionIdx < toIdx; sessionIdx++) {
    if (ctx.skip?.(sessionIdx)) continue;
    const chatSessionId = swarmAttemptChatSessionId(
      runId,
      targetSessionIdentity(target),
      sessionIdx,
    );
    try {
      const claim = await reportAttemptFn(convexHttpUrl, bearer, {
        projectId,
        runId,
        hostId,
        ...(targetId ? { targetId } : {}),
        sessionIdx,
        status: "running",
        chatSessionId,
      });
      if (claim.canceled) return;
      const terminal = await reportAttemptFn(convexHttpUrl, bearer, {
        projectId,
        runId,
        hostId,
        ...(targetId ? { targetId } : {}),
        sessionIdx,
        status: "rate_limited",
        chatSessionId,
        errorCode: transient ? transient.code : "rate_limited",
        ...(transient ? { errorMessage: transient.message } : {}),
      });
      if (terminal.canceled) return;
    } catch (err) {
      logger.warn(
        "[swarm.runner] failed to mark remaining target attempt rate_limited",
        {
          runId,
          hostId,
          targetId,
          sessionIdx,
          error: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }
}

/**
 * Mark a failed target-worker's not-yet-terminal attempts (`[fromIdx, toIdx)`)
 * as `failed` (errorCode `host_worker_failed` — kept for backend/dashboard
 * compat). Sibling of {@link markRemainingTargetAttemptsRateLimited}: walk the
 * target's own attempts via the reportAttempt state machine (claim `running` +
 * the deterministic chatSessionId, then report the terminal). Re-claiming an
 * already-claimed `running` attempt with the SAME chatSessionId is idempotent;
 * an already `succeeded`/`failed` attempt rejects the re-claim (terminal is
 * immutable) and is skipped. Entirely best-effort — a failure is logged and the
 * sweep continues; the backend stale-run cron backstops anything missed.
 */
async function markRemainingTargetAttemptsFailed(
  ctx: {
    convexHttpUrl: string;
    bearer: string;
    projectId: string;
    runId: string;
    target: PinnedHostExecutionSpec;
    /** Conversations to leave alone (sponsored ones, swept by the run finalize). */
    skip?: (sessionIdx: number) => boolean;
    reportAttemptFn: typeof reportAttempt;
  },
  fromIdx: number,
  toIdx: number,
  errorCode = "host_worker_failed",
  /** Stored on every swept attempt, so none of them reads as "unknown". */
  errorMessage?: string,
  /**
   * Leave an attempt alone when its claim did not apply: another runner owns
   * it and its terminal. Only for a sweep that starts PAST this runner's own
   * attempts. The worker-failure sweep re-claims this runner's in-flight
   * attempt, whose idempotent re-claim also reports `applied: false`.
   */
  onlyUnclaimed = false,
): Promise<void> {
  const { convexHttpUrl, bearer, projectId, runId, target, reportAttemptFn } = ctx;
  const { hostId, targetId } = target;
  for (let sessionIdx = fromIdx; sessionIdx < toIdx; sessionIdx++) {
    if (ctx.skip?.(sessionIdx)) continue;
    const chatSessionId = swarmAttemptChatSessionId(
      runId,
      targetSessionIdentity(target),
      sessionIdx,
    );
    try {
      const claim = await reportAttemptFn(convexHttpUrl, bearer, {
        projectId,
        runId,
        hostId,
        ...(targetId ? { targetId } : {}),
        sessionIdx,
        status: "running",
        chatSessionId,
      });
      if (claim.canceled) return;
      if (onlyUnclaimed && !claim.applied) continue;
      const terminal = await reportAttemptFn(convexHttpUrl, bearer, {
        projectId,
        runId,
        hostId,
        ...(targetId ? { targetId } : {}),
        sessionIdx,
        status: "failed",
        chatSessionId,
        errorCode,
        ...(errorMessage ? { errorMessage } : {}),
      });
      if (terminal.canceled) return;
    } catch (err) {
      logger.warn(
        "[swarm.runner] failed to mark remaining target attempt failed",
        {
          runId,
          hostId,
          targetId,
          sessionIdx,
          error: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }
}

/** Best-effort whole-run finalize; logs and swallows any failure. */
async function finalizeRun(
  ctx: {
    convexHttpUrl: string;
    bearer: string;
    projectId: string;
    runId: string;
  },
  args: {
    terminalStatus?: Exclude<SwarmAttemptStatus, "pending" | "running">;
    errorCode?: string;
    errorMessage?: string;
    recovery?: CreditRecovery;
    /**
     * `credits`: finalize credit-funded attempts only, sponsored ones are left
     * alone. `sponsored`: the reverse.
     */
    fundingScope?: "credits" | "sponsored";
  },
): Promise<void> {
  try {
    await finalizePendingAttempts(ctx.convexHttpUrl, ctx.bearer, {
      projectId: ctx.projectId,
      runId: ctx.runId,
      ...args,
    });
    logEvent("run.finalize_pending", {
      runId: ctx.runId,
      errorCode: args.errorCode,
    });
  } catch (err) {
    logger.warn("[swarm.runner] finalize-pending failed", {
      runId: ctx.runId,
      errorCode: args.errorCode,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
