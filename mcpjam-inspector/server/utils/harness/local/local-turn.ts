import { startLocalHarnessMcpPlane, type LocalHarnessMcpPlaneArgs } from "./mcp-plane.js";
import { readLocalHarnessAuthorization } from "./authorization.js";
/**
 * Everything a turn needs to run on the user's own machine, behind ONE call.
 *
 * ── Why this module exists rather than a branch per step ─────────────────
 * `runHarnessTurn` is long, and every step of its cloud path — reserve a box,
 * wake it, install an egress transform, lease against a computer id — has a
 * local answer that is not "the same thing with a flag". Threading a
 * conditional through each would leave the two paths interleaved and neither
 * legible.
 *
 * So the local path is assembled here and handed back in the shape the turn
 * already consumes: a sandbox provider, an auth bag, a working directory, and a
 * teardown. `runHarnessTurn` branches once.
 *
 * ── The order these steps must happen in ─────────────────────────────────
 *  1. availability — the single chokepoint. Kill switch, actor, compatibility,
 *     workspace grant, runtime identity, consent, each re-derived rather than
 *     taken from the caller. A refusal here is the whole answer.
 *  2. the lease — obtained BEFORE anything is spawned, because a supervised
 *     tree with no credential is a process running for nothing.
 *  3. the gateway — bound before the provider, because the provider's
 *     environment names it.
 *  4. the provider — which starts the supervisor's bridge on first use.
 *
 * Teardown runs in the reverse order and never skips a step because an earlier
 * one failed: a gateway left listening with a live lease is a credential nobody
 * is watching.
 */
import { logger } from "../../logger.js";
import type { HarnessAuth, HarnessId } from "../registry.js";
import type { ModelReasoningEffort, ModelSelection } from "@mcpjam/sdk/browser";
import type { HarnessOrgLeaseUpstream } from "../harness-org-lease.js";
import {
  resolveLocalHarnessAvailability,
  type LocalHarnessActor,
  type LocalHarnessLaunchPlan,
} from "./availability.js";
import { resolveNodeLauncher } from "./node-launcher.js";
import { openTurnCredential, type TurnCredential } from "./turn-credential.js";
import { headlessLocalHarness } from "./headless.js";
import { noteRuntimeLaunch, readRuntimeInstallStatus } from "./runtime-install.js";
import { takeTurnRuntimeStatus } from "./turn-runtime-status.js";
import {
  reserveRuntimeUse,
  type RuntimeOperationKey,
  type RuntimeUseReservation,
} from "./runtime-lifecycle.js";
import { runtimeInstallRoot } from "./runtime-install.js";
import {
  localPackTarget,
  SUPPORTED_LOCAL_HARNESS_IDS,
  type SupportedLocalHarnessId,
} from "./targets.js";
import {
  hasLocalTurnPark,
  hasParkedLocalSession,
  invalidateParkedLocalSession,
  noteParkedLocalSessionEnded,
  parkLocalSession,
  parkLocalTurn,
  releaseParkedLocalSession,
  type ParkedLocalSession,
  type ParkInvalidationReason,
} from "./approval-park.js";
import {
  adoptKeptLocalTurn,
  adoptParkedLocalTurn,
  reportEndedKeptRuntime,
  runtimeStillSelected,
  type LiveLocalRuntime,
} from "./parked-runtime.js";
import { bridgeGenerationOf, type KeptRuntimeTurn } from "./kept-runtime.js";
import type { KeptRuntimeOutcome } from "../harness-turn-event.js";
import { localRuntime } from "./runtimes/index.js";
import { harnessDisplayName } from "../../../../shared/harness-model-support.js";
import {
  createSupervisedLocalHarnessProvider,
  removeSessionStateDir,
  sessionStateDirFor,
} from "./supervised-provider.js";
import { LocalHarnessSupervisor } from "./supervisor.js";
import { localHarnessStateRoot } from "./grants.js";
import {
  getRegisteredKeyId,
  readLocalInstanceIdentity,
} from "./instance-key.js";
import {
  endLocalHarnessSession,
  forgetLocalHarnessSession,
  forgetLocalHarnessSessionRecord,
  registerLocalHarnessSession,
  getLocalHarnessSession,
  type LocalHarnessSessionRecord,
} from "./session-registry.js";
import { join } from "node:path";
import { toAdapterPath } from "./adapter-path.js";
import { validateLocalHarnessSecretEnv } from "./session-env.js";
import { mkdir, stat } from "node:fs/promises";
import { reserveLoopbackPort } from "./bridge-endpoint.js";

/**
 * The turn's declared local target — opaque ids only.
 *
 * Every one of these is re-derived or re-verified by the availability gate; the
 * caller states which target it means, not what that target is allowed to do.
 */
export interface LocalHarnessExecutionTarget {
  kind: "local-native";
  workspaceGrantId: string;
  runtimeId: string;
  machineId: string;
  permissionProfile: "read-only" | "workspace-edits" | "unrestricted";
  policyVersion: string;
  /** Plaintext consent capability from the request header. NEVER persisted. */
  grantToken: string;
  /** The acting user, resolved by the route from the verified bearer. */
  actingUserId: string;
  /** Server scheduler-owned session identity; never parsed from renderer input. */
  localSessionId?: string;
  targetId?: string;
  sessionIdx?: number;
}

export interface PreparedLocalHarnessTurn {
  plan: LocalHarnessLaunchPlan;
  firstGeneration?: NonNullable<LocalHarnessSessionRecord["gateway"]>["firstGeneration"];
  observeClaude?: NonNullable<LocalHarnessSessionRecord["gateway"]>["observeClaude"];
  bindMcpPlane: (args: LocalHarnessMcpPlaneArgs) => Promise<Awaited<ReturnType<typeof startLocalHarnessMcpPlane>>>;
  /** The AI SDK sandbox provider the turn assembles its harness over. */
  sandbox: ReturnType<typeof createSupervisedLocalHarnessProvider>;
  /** What the child is handed: a gateway and a per-session capability, or a
   *  short-lived runtime login (`turn-credential.ts`). */
  auth: HarnessAuth;
  /**
   * The agent's working directory, RELATIVE to the provider's default.
   *
   * Always `project` — the symlink into the granted workspace. The framework
   * refuses "." and refuses an absolute path, and pointing it at the workspace
   * directly is what put bridge state inside the user's checkout.
   */
  sandboxWorkDir: string;
  /** Adapter-facing path of the session's synthetic HOME, where its runtime
   *  keeps skills (the folder is the runtime's skills descriptor's). */
  homeDir: string;
  /**
   * Where this session's composer attachments land: the session's own state
   * directory, never the workspace (the user's real checkout, reached through
   * the `project` symlink). `writeDir` is the file API's spelling, `agentDir`
   * the native path the agent is told to read; they differ only on Windows.
   */
  attachmentsDir: { writeDir: string; agentDir: string };
  /** Observed before preparation creates the directory; a sidecar alone is insufficient. */
  sessionStateExists: boolean;
  permissionMode: "allow-reads" | "allow-edits" | "allow-all";
  /** The lease's run; null for a runtime login, which takes no lease. */
  brokerRunId: string | null;
  /**
   * Present when the turn's lease runs on the organization's own provider
   * key, as the backend recorded it (profile + hashed credential revision).
   */
  orgUpstream?: HarnessOrgLeaseUpstream;
  /** Fields for the turn's timing telemetry. Durations, never paths. */
  timings: {
    localRuntimeVerifyMs: number;
    localGatewayReadyMs: number;
  };
  /** Idempotent. Revokes the gateway, revokes the lease, stops the tree. */
  teardown: () => Promise<void>;
  /** End the lane: remove private state only after a proven process stop. */
  discardState: () => Promise<void>;
  /**
   * Park this live runtime on a human approval instead of tearing it down
   * (`approval-park.ts`). Holds model traffic and revokes the lease now; the
   * tree, bridge, relay and gateway port stay up until a decision, a Stop, the
   * idle TTL or a process death. Returns the park, for this turn's own late
   * Stop (`endParkIfWaiting`), or null when it could not park (the session
   * was ended meanwhile) — the caller then tears down as usual.
   *
   * Only meaningful for a harness whose pending approval lives in the process
   * (`liveApprovalRuntime`: Claude Code, Codex and GitHub Copilot CLI). After
   * a successful park the caller must NOT run `teardown`: the parked record
   * owns cleanup from here.
   */
  park: (args: {
    /** The live process generation: the bridge token of the suspended turn. */
    generation: string;
    pendingApprovalIds: readonly string[];
    ttlMs?: number;
  }) => ParkedLocalSession | null;
  /**
   * Keep this runtime for the conversation's next turn instead of tearing it
   * down, after a turn that completed (`kept-runtime.ts`). Holds traffic,
   * revokes the lease and resolves the park like `park`. Resolves null,
   * keeping nothing, when the turn made a call that can leave a process
   * running, the process carries materialized secrets, its pack is no longer
   * the one a fresh turn would select or an install is in flight, or the
   * registry declines (`parkLocalTurn`); the caller then tears down as usual.
   * After a park the caller must NOT run `teardown`.
   */
  parkTurn: (args: {
    /** What the turn asked for (`keptLocalRuntimeTurn`). */
    kept: KeptRuntimeTurn;
    /** The state the turn commits, which names the live bridge. */
    resumeState: unknown;
    /** The lane state version that commit produces. */
    stateVersion: number;
    /** Every tool call the turn made, as the turn observed them. */
    toolCalls: readonly { toolName: string; serverId?: string }[];
  }) => Promise<ParkedLocalSession | null>;
  /** Adopted from a turn park: resume from the live bridge, not from disk. */
  keptRuntime?: boolean;
  /** A continuation finished without pausing again: give cleanup back to
   *  this turn's own teardown. No-op when nothing was parked. */
  unpark: () => void;
}

export type LocalHarnessTurnPreparation =
  | { ok: true; prepared: PreparedLocalHarnessTurn }
  | { ok: false; status: string; message: string };

/**
 * ONE supervisor per process, not per turn.
 *
 * The supervisor owns the durable process registry and the janitor that
 * reclaims trees orphaned by a crash. Two of them in one process would each
 * see the other's records as orphans and reclaim trees that are very much
 * alive.
 */
let sharedSupervisor: LocalHarnessSupervisor | null = null;

export function localHarnessSupervisor(): LocalHarnessSupervisor {
  sharedSupervisor ??= new LocalHarnessSupervisor();
  return sharedSupervisor;
}

export interface PrepareLocalHarnessTurnArgs {
  target: LocalHarnessExecutionTarget;
  harnessId: HarnessId;
  modelId: string;
  sessionId: string;
  runId: string;
  evalIterationId?: string;
  journeyRunId?: string;
  targetId?: string;
  sessionIdx?: number;
  hostId?: string;
  actor: LocalHarnessActor;
  projectId: string;
  /**
   * Installed adapter version. Omitted, it is read from the installed package —
   * which is where it has to come from, because the manifest's pin exists to be
   * compared against what is ACTUALLY installed.
   */
  installedAdapterVersion?: string;
  getCleanupAuthorization?: () => Promise<string>;
  /** The user's bearer, for the lease start. Never persisted here. */
  bearer: string;
  /** Attended Off requires durable consent; unattended modes keep their mapping. */
  requireToolApproval?: boolean;
  /** A server skill needs native command requests even on unattended runs. */
  holdNativeCommands?: boolean;
  /**
   * Set when this turn delivers decisions to an approval a LIVE runtime is
   * parked on. The parked runtime is re-adopted — authorization re-checked, a
   * fresh lease bound to the same gateway — instead of starting a new tree;
   * and if it is gone, the turn is refused rather than replayed.
   */
  approvalContinuation?: {
    /** The bridge token recorded with the suspended turn. */
    generation: string;
    approvalIds: readonly string[];
  };
  /** Set when this turn may adopt the runtime its lane's last turn kept. */
  keptRuntime?: KeptRuntimeTurn;
  /** Hears whether a runtime the lane's last turn kept was adopted, or why not. */
  onKeptRuntime?: (outcome: KeptRuntimeOutcome) => void;
  scope?: "attended" | "unattended";
  /** Materialized project secrets; runtime-owned credential names are refused. */
  scopedEnv?: Readonly<Record<string, string>>;
  onSecretEnvDelivered?: () => void;
  maxOutputTokens?: number;
  /** The turn's reasoning effort, carried on the lease start. */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * The turn's saved selection; an org selection makes the lease run on the
   * organization's own key (and is refused, never downgraded, when it can't).
   */
  modelSelection?: ModelSelection | null;
  signal?: AbortSignal;
}

function asLocalHarnessId(harnessId: string): SupportedLocalHarnessId | null {
  return (SUPPORTED_LOCAL_HARNESS_IDS as readonly string[]).includes(harnessId)
    ? (harnessId as SupportedLocalHarnessId)
    : null;
}

export async function prepareLocalHarnessTurn(
  args: PrepareLocalHarnessTurnArgs,
): Promise<LocalHarnessTurnPreparation> {
  const harnessId = asLocalHarnessId(args.harnessId);
  if (harnessId === null) {
    return {
      ok: false,
      status: "harness-not-supported",
      message: `${args.harnessId} cannot run on this machine.`,
    };
  }
  validateLocalHarnessSecretEnv(args.scopedEnv ?? {}, harnessId);
  const displayName = harnessDisplayName(harnessId);

  // A decision for an approval a live runtime is parked on: hand that runtime
  // to this turn, or refuse. Never replay the approval into a fresh process.
  if (args.approvalContinuation) {
    return adoptParkedLocalTurn(args, harnessId, args.approvalContinuation);
  }
  const autoApproveRefused = args.scope !== "unattended" && args.requireToolApproval === false &&
    !(await readLocalHarnessAuthorization(args.target.actingUserId, args.target.machineId, args.projectId, harnessId))?.autoApproveAcknowledgedAt;
  // The runtime this conversation's last turn kept: adopted only by a turn
  // that may run at all; otherwise ended below, and the turn starts fresh.
  if (!autoApproveRefused && hasLocalTurnPark(args.sessionId)) {
    const kept = await adoptKeptLocalTurn(args, harnessId);
    if (kept.ok) return kept;
  }
  // A NEW prompt on a session still parked on an approval supersedes the
  // pending decision: the action it was waiting on will not run, and the
  // conversation continues from disk in a fresh process.
  if (hasParkedLocalSession(args.sessionId)) {
    await invalidateParkedLocalSession(args.sessionId, "superseded");
  }
  // Nothing was adopted: say why the runtime the lane names is gone, if it was kept.
  reportEndedKeptRuntime(args);
  if (autoApproveRefused) {
    return { ok: false, status: "auto-approve-consent-required", message: "Allow commands without asking before turning Tool Approval off on this computer." };
  }
  const verifyStartedAt = Date.now();

  // The pack's install root is where availability looks for a runtime. Reading
  // it from the installer rather than a constant means the Electron override
  // and the npx default cannot disagree.
  // SELECTED per build (desired, or the permitted previous while an update is
  // in flight or after a rollback), preferring the runtime this target's grant
  // names while it is still selectable — so an update that activated in the
  // background does not refuse this turn; the client renews onto it. Read once
  // a turn: a target readiness just minted comes with the selection its
  // runtime was resolved from.
  const runtimeStatus = takeTurnRuntimeStatus(args.target) ?? await readRuntimeInstallStatus({
    harnessId,
    preferRuntimeId: args.target.runtimeId,
  });
  if (runtimeStatus.state !== "ready") {
    return {
      ok: false,
      status: "runtime-unavailable",
      message:
        runtimeStatus.state === "absent"
          ? `The local ${displayName} runtime is not installed on this machine yet.`
          : runtimeStatus.state === "revoked"
            ? runtimeStatus.message
            : `The local ${displayName} runtime is not usable (${runtimeStatus.state}).`,
    };
  }

  // ── Reserve the runtime BEFORE verifying it ──────────────────────────────
  //
  // Not after, and not at spawn. The window that has to be covered runs from
  // before the digest is read until after the last supervised child is dead: a
  // pack replaced anywhere inside it means this session verified one tree and
  // executed another. An install in another Inspector window, or the install
  // CLI, consults these reservations and refuses to replace a runtime that has
  // one — so taking it late is the same as not taking it.
  //
  // Released on every exit that is not a started session: a refusal returned
  // below, a throw, and — for a session that did start — the teardown that
  // runs when it ends.
  const target = localPackTarget();
  const lifecycleKey: RuntimeOperationKey | null =
    target === null
      ? null
      : {
          runtimeRoot: runtimeInstallRoot(),
          harnessId,
          target,
          packVersion: runtimeStatus.packVersion,
          treeDigest: runtimeStatus.digest,
        };
  let runtimeUse: RuntimeUseReservation | null = null;
  if (lifecycleKey !== null) {
    try {
      runtimeUse = await reserveRuntimeUse({
        key: lifecycleKey,
        runtimeRoot: runtimeStatus.runtimeRoot,
        label: args.sessionId,
      });
    } catch (error) {
      // A reservation that cannot be TAKEN is a refusal, not something to
      // shrug off. It is what stops another Inspector — or the install CLI —
      // replacing the tree this session's children are about to execute from,
      // so running without one means running unprotected, quietly.
      //
      // Refused as `runtime-unavailable` with the reason, rather than letting
      // an ENOSPC or an EACCES on a read-only runtime root escape as an
      // unhandled error out of turn preparation. The user sees what is wrong
      // with their machine instead of a stack trace.
      return {
        ok: false,
        status: "runtime-unavailable",
        message:
          "This Inspector could not reserve the local runtime, so it will " +
          "not start a session that another process could replace underneath: " +
          `${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const releaseRuntimeUse = async () => {
    const held = runtimeUse;
    runtimeUse = null;
    await held?.release();
  };

  try {
    const prepared = await prepareWithReservedRuntime({
      args,
      harnessId,
      runtimeStatus,
      verifyStartedAt,
      releaseRuntimeUse,
    });
    // Ownership passes to the session's teardown ONLY on success.
    //
    // A refusal is a RESOLVED value here, not a throw, so it never reaches the
    // `catch` below. Without this the reservation outlived every declined turn
    // — and it does not decay, because the owner it names is this live server
    // process. `activateVerifiedPack` then refuses to replace a version
    // directory that is "in use by N running session(s)", counting sessions
    // that never started, so one refused turn disabled reinstall and repair
    // for the rest of the process's life.
    if (!prepared.ok) await releaseRuntimeUse();
    return prepared;
  } catch (error) {
    await releaseRuntimeUse();
    throw error;
  }
}

/**
 * The body of `prepareLocalHarnessTurn`, with the runtime reservation held.
 *
 * Split out so every refusal path below is one `return` rather than a
 * `release(); return` pair that a later edit can forget one half of. The
 * caller releases the reservation for anything that is not a started session
 * — a resolved refusal as well as a throw — and only the success path hands
 * ownership of it to the session's teardown.
 */
async function prepareWithReservedRuntime(outer: {
  args: PrepareLocalHarnessTurnArgs;
  harnessId: SupportedLocalHarnessId;
  runtimeStatus: Extract<
    Awaited<ReturnType<typeof readRuntimeInstallStatus>>,
    { state: "ready" }
  >;
  verifyStartedAt: number;
  releaseRuntimeUse: () => Promise<void>;
}): Promise<LocalHarnessTurnPreparation> {
  const args = outer.args;
  const harnessId = outer.harnessId;
  const runtimeStatus = outer.runtimeStatus;
  const verifyStartedAt = outer.verifyStartedAt;
  // Validate before minting a lease, including ids recovered from a sidecar.
  const sessionStateDir = sessionStateDirFor(
    localHarnessStateRoot(),
    args.sessionId,
  );
  if (getLocalHarnessSession(args.sessionId)) {
    return {
      ok: false,
      status: "session-still-running",
      message:
        "The previous local turn is still stopping. Try again once it has stopped.",
    };
  }

  const availability = await resolveLocalHarnessAvailability({
    target: {
      kind: "local-native",
      harnessId,
      machineId: args.target.machineId,
      workspaceGrantId: args.target.workspaceGrantId,
      runtimeId: args.target.runtimeId,
      permissionProfile: args.target.permissionProfile,
      policyVersion: args.target.policyVersion,
    },
    actor: args.actor,
    scope: args.scope,
    // Server-derived, never from a request body: consent binds to a user, and
    // a user the caller names is a user the caller chose.
    userId: args.target.actingUserId,
    projectId: args.projectId,
    grantToken: args.target.grantToken,
    runtimeRoot: runtimeStatus.runtimeRoot,
    runtimeDigest: runtimeStatus.digest,
    installedAdapterVersion:
      args.installedAdapterVersion ??
      localRuntime(harnessId).installedAdapterVersion(),
    // The provider re-verifies the runtime right before it spawns the bridge
    // (`assertCanStart`), so this turn verifies it once, at exec.
    runtimeVerifiedAtSpawn: true,
  });
  if (!availability.available) {
    return {
      ok: false,
      status: availability.status,
      message: availability.message,
    };
  }
  const plan = availability.plan;
  const localRuntimeVerifyMs = Date.now() - verifyStartedAt;

  // Attended turns keep ask mode across toggle changes. Off is implemented
  // by answering native requests in MCPJam, rather than widening permissions.
  const permissionMode = args.scope !== "unattended" || args.requireToolApproval || args.holdNativeCommands
    ? ("allow-reads" as const)
    : plan.permissionMode;

  // The credential FIRST. A supervised tree with no credential is a process
  // running for nothing, and one that discovers it mid-turn has already spent
  // the user's time.
  const identity = await readLocalInstanceIdentity();
  // A headless run registers no instance: its caller's lease authorizes the
  // model calls (`headless.ts`).
  const keyId = identity.keyId ?? getRegisteredKeyId() ?? (headlessLocalHarness() ? "" : null);
  if (keyId === null) {
    return {
      ok: false,
      status: "consent-required",
      message:
        "This installation is not registered for local execution yet. " +
        "Re-authorize local execution on this machine.",
    };
  }
  const supervisor = localHarnessSupervisor();
  const opened = await openTurnCredential({
    credential: localRuntime(harnessId).credential,
    harnessId: args.harnessId,
    projectId: args.projectId,
    modelId: args.modelId,
    machineId: identity.machineId,
    keyId,
    runId: args.runId,
    evalIterationId: args.evalIterationId,
    journeyRunId: args.journeyRunId,
    targetId: args.targetId,
    sessionIdx: args.sessionIdx,
    hostId: args.hostId,
    maxOutputTokens: args.maxOutputTokens,
    reasoningEffort: args.reasoningEffort,
    modelSelection: args.modelSelection,
    bearer: args.bearer,
    getCleanupAuthorization: args.getCleanupAuthorization,
    signal: args.signal,
    // Asked of the supervisor rather than captured as a pid set, because the
    // tree grows: the bridge spawns the vendor CLI after the gateway listens.
    isSupervisedPid: (pid) => supervisor.ownsPid(args.sessionId, pid),
  });
  if (!opened.ok) return { ok: false, status: opened.status, message: opened.message };
  const credential = opened.credential;

  // From here the credential exists: a lease, and shortly a loopback listener
  // that can spend it, or a runtime login. Every step below can fail — a state directory that will not create, a
  // port nothing will give up, a launcher that refuses the pack's node — and a
  // failure that escaped this stretch used to leave BOTH behind: no registry
  // record, so `stop-all` could not reach them, and no teardown, so only the
  // lease's own TTL would have ended it. The module header calls that "a
  // credential nobody is watching"; this is what makes the setup path obey it
  // too, not just the teardown path.
  try {
    const sessionStateExists = await stat(sessionStateDir)
      .then((entry) => entry.isDirectory())
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
    await mkdir(sessionStateDir, { recursive: true, mode: 0o700 });

    const hooksPath = join(sessionStateDir, "empty-git-hooks");
    if (args.scope === "unattended") await mkdir(hooksPath, { recursive: true, mode: 0o700 });
    const listening = await credential.listen();
    if (!listening.ok) return { ok: false, status: listening.status, message: listening.message };
    const started = credential.gateway;
    const localGatewayReadyMs = listening.readyMs;

    const bridgePort = await reserveLoopbackPort();
    const launcher = resolveNodeLauncher({
      // Inside the tree the digest just covered. The npx server's own execPath
      // is not, and Electron cannot be a launcher at all.
      bundledNodePath: plan.runtime.nodePath ?? "",
    });

    const sandbox = createSupervisedLocalHarnessProvider({
      harnessId,
      manifest: plan.manifest,
      runtime: plan.runtime,
      supervisor,
      launcher,
      workspacePath: plan.workspacePath,
      workspaceGrantId: plan.target.workspaceGrantId,
      sessionStateDir,
      onBridgeStarted: async () => {
        void noteRuntimeLaunch({ harnessId, status: runtimeStatus, outcome: { ok: true } });
        if (Object.keys(args.scopedEnv ?? {}).length) args.onSecretEnvDelivered?.();
      },
      onBridgeFailed: ({ phase, message }) => {
        void noteRuntimeLaunch({
          harnessId,
          status: runtimeStatus,
          outcome: { ok: false, reason: `${phase}: ${message.slice(0, 300)}` },
        });
      },
      targetKind: "local-native",
      bridgePort,
      scopedEnv: {
        ...(args.scopedEnv ?? {}),
        ...(args.scope === "unattended" ? { GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooksPath, GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "" } : {}),
        // Last, so nothing above can replace it: a runtime login. Project
        // secrets may not use its names (`reservedSecretEnv`).
        ...listening.env,
      },
    });

    // Built before the teardown that has to drop it, so the drop can prove the
    // entry under this id is still the one this turn registered.
    let mcpPlane: Awaited<ReturnType<typeof startLocalHarnessMcpPlane>> | undefined;
    const sessionRecord: LocalHarnessSessionRecord = {
      userId: args.target.actingUserId,
      projectId: args.projectId,
      sessionId: args.sessionId,
      runtimeId: plan.runtime.runtimeId,
      workspaceGrantId: plan.target.workspaceGrantId,
      grantId: plan.grantId,
      brokerRunId: credential.brokerRunId,
      // The MCP relay closes with the gateway, or on its own without one.
      gateway: started
        ? {
            ...started,
            revoke: () => { started.revoke(); mcpPlane?.hold(); },
            close: async () => {
              try { await started.close(); } finally { await mcpPlane?.close(); }
            },
          }
        : null,
      ...(started ? {} : { relay: { hold: () => mcpPlane?.hold(), close: async () => await mcpPlane?.close() } }),
      stop: async () => await supervisor.stopSession(args.sessionId),
      revokeLease: () => credential.revoke(),
      releaseRuntime: outer.releaseRuntimeUse,
      // A Stop, stop-all, workspace or project stop ends a parked session
      // through this registry; the parked record must stop answering at once.
      onEnded: () => noteParkedLocalSessionEnded(args.sessionId),
      startedAt: Date.now(),
    };

    let treeStopped = false;
    const teardownOnce = onceAsync(async () => {
      // A park record holding this runtime goes with it, whichever path ends
      // it (a kept runtime's turn whose key was replaced, `org-key-preparation.ts`).
      releaseParkedLocalSession(args.sessionId, live);
      try {
        sessionRecord.gateway?.revoke();
        await sessionRecord.gateway?.close();
        sessionRecord.relay?.hold();
        await sessionRecord.relay?.close();
      } finally {
        await credential.revoke();
        // Stop the supervised tree, THEN give up the reservation. This is the
        // teardown a normal turn takes — `run-harness-turn.ts` calls it when
        // the model stream ends — and `endLocalHarnessSession` never reaches
        // it, so nothing else was going to stop the tree on this path. The
        // reservation is what stops another process replacing the directory
        // these children execute from, so releasing it while they are still
        // alive is the one ordering that must not happen.
        //
        // And only when the stop SUCCEEDED. `stopSession` answers
        // `{ stopped, escaped }`, and a `finally` that released regardless
        // handed the directory back while escaped children were still
        // executing from it — `activateVerifiedPack` would then be free to
        // replace it. A tree that cannot be proven down keeps its claim; the
        // reservation outliving a leak is the safe direction.
        const stop = await supervisor.stopSession(args.sessionId);
        // Dropped from the registry only in here, and only on a proven stop.
        //
        // Dropping it FIRST — which is what this did — was right for the normal
        // case and wrong for the one the check above exists for: it deleted the
        // record, then declined to release, leaving an escaped tree holding the
        // reservation with nothing left in this process that could stop it or
        // hand it back. `stop-all` reads this map, so the retry path went out
        // with the record. Keeping it registered is also the honest count: that
        // session really is still running.
        //
        // On the normal path this still drops the record, which is the reason
        // it is here at all — a completed turn that left one behind would add a
        // dead session to `stop-all` and to the telemetry count every time.
        //
        // And by RECORD, not by id: this runs after a SIGTERM grace now, and by
        // id alone a late teardown would remove whatever is registered under
        // that id at the time — a live session from a later turn included.
        if (stop.stopped) {
          treeStopped = true;
          forgetLocalHarnessSessionRecord(sessionRecord);
          await outer.releaseRuntimeUse();
        }
      }
    });

    // Registered so `stop-all` and the abort path can end this session without
    // holding a reference to the turn that created it.
    registerLocalHarnessSession(sessionRecord);

    logger.info("[local-harness] turn prepared", {
      sessionId: args.sessionId,
      runtimeId: plan.runtime.runtimeId,
      permissionMode,
      localRuntimeVerifyMs,
      localGatewayReadyMs,
    });

    const live: LiveLocalRuntime = {
      prepared: undefined as unknown as PreparedLocalHarnessTurn,
      userId: args.target.actingUserId,
      projectId: args.projectId,
      runtimeId: plan.runtime.runtimeId,
      workspaceGrantId: plan.target.workspaceGrantId,
      credentialKind: credential.kind,
      runtimeDigest: runtimeStatus.digest,
      bindGrant: (grantId) => {
        sessionRecord.grantId = grantId;
      },
      restartWallClock: () => supervisor.restartWallClock(args.sessionId),
      resetFirstGeneration: started?.resetFirstGeneration,
      rebindLease: (next) => {
        credential.rebind(next);
        sessionRecord.brokerRunId = next.runId;
      },
      revokeCurrentLease: () => credential.revoke(),
    };
    // What every park of this runtime shares: ONE owner for cleanup (the
    // registry, which revokes the gateway and the lease, stops the tree and
    // releases the runtime together), a liveness probe, and the hold.
    const parkedEnd = async (reason: ParkInvalidationReason) => {
      logger.info("[local-harness] ending parked session", {
        sessionId: args.sessionId,
        reason,
      });
      await endLocalHarnessSession(args.sessionId);
    };
    const isAlive = () => supervisor.liveProcessCount(args.sessionId) > 0;
    const holdModelTraffic = () => {
      // Nothing is generated while nothing is asked of it, and the lease is
      // not kept live across a wait: a fresh one is minted, after re-checking
      // authorization, when a decision or the next turn arrives. A login has
      // nothing to hold.
      credential.hold();
      mcpPlane?.hold();
    };
    const prepared: PreparedLocalHarnessTurn = {
      plan,
      bindMcpPlane: async (next) => {
        if (mcpPlane) mcpPlane.rebind(next);
        else mcpPlane = await startLocalHarnessMcpPlane(next);
        return mcpPlane;
      },
      sandbox,
      // Named the way this runtime's CLI reads it. Neither a lease nor a
      // runtime login reaches the adapter.
      auth: {
        ...listening.auth,
        ...(args.scope !== "unattended"
          ? localRuntime(harnessId).attendedBridgeEnv
          : {}),
      },
      sandboxWorkDir: "project",
      homeDir: toAdapterPath(join(sessionStateDir, "home")),
      attachmentsDir: {
        writeDir: toAdapterPath(join(sessionStateDir, "attachments")),
        agentDir: join(sessionStateDir, "attachments"),
      },
      sessionStateExists,
      permissionMode,
      brokerRunId: credential.brokerRunId,
      ...(credential.orgUpstream ? { orgUpstream: credential.orgUpstream } : {}),
      ...(started?.firstGeneration ? { firstGeneration: started.firstGeneration } : {}),
      ...(started?.observeClaude ? { observeClaude: started.observeClaude } : {}),
      timings: { localRuntimeVerifyMs, localGatewayReadyMs },
      teardown: teardownOnce,
      discardState: onceAsync(async () => {
        await teardownOnce();
        if (treeStopped) await removeSessionStateDir(sessionStateDir);
      }),
      park: (parkArgs) =>
        parkLocalSession<LiveLocalRuntime>({
          sessionId: args.sessionId,
          generation: parkArgs.generation,
          userId: args.target.actingUserId,
          projectId: args.projectId,
          pendingApprovalIds: parkArgs.pendingApprovalIds,
          resources: live,
          ...(parkArgs.ttlMs !== undefined ? { ttlMs: parkArgs.ttlMs } : {}),
          end: parkedEnd,
          isAlive,
          holdModelTraffic,
        }),
      parkTurn: async ({ kept, resumeState, stateVersion, toolCalls }) => {
        // A runtime on a login is never kept: adopting a kept runtime mints a
        // lease for its gateway, and a login that idles runs out within the hour.
        if (credential.kind !== "gateway") return null;
        const generation = bridgeGenerationOf(resumeState);
        // Never kept with materialized secrets in its environment: an idle
        // process would hold them for as long as it waits.
        if (generation === undefined || Object.keys(args.scopedEnv ?? {}).length > 0) return null;
        // Nor after a turn that ran a command or anything else that can leave
        // a process behind, approved or not: the next turn would inherit it
        // (a shell it could drive) without asking. An MCP call names a server.
        const keeping = localRuntime(harnessId).keptBetweenTurns;
        if (!keeping || toolCalls.some((call) => call.serverId === undefined && keeping.processTools.includes(call.toolName))) return null;
        // Nor on a pack a fresh turn would not select, or one an install in
        // flight may replace: the next turn starts on what is current. A
        // selection that cannot be read keeps nothing; the turn's commit is
        // never put at risk for it.
        const selected = await readRuntimeInstallStatus({ harnessId }).then(
          (status) => runtimeStillSelected(status, runtimeStatus.digest),
          (error: unknown) => {
            logger.warn("[local-harness] runtime selection unreadable; not keeping the runtime", {
              error: error instanceof Error ? error.name : typeof error,
            });
            return false;
          },
        );
        if (!selected) return null;
        return parkLocalTurn<LiveLocalRuntime>({
          sessionId: args.sessionId,
          generation,
          userId: args.target.actingUserId,
          projectId: args.projectId,
          harnessId,
          runtimeDigest: runtimeStatus.digest,
          stateVersion,
          fingerprint: kept.fingerprint,
          resources: live,
          end: parkedEnd,
          isAlive,
          holdModelTraffic,
        });
      },
      unpark: () => releaseParkedLocalSession(args.sessionId),
    };
    live.prepared = prepared;
    return { ok: true, prepared };
  } catch (error) {
    // Whatever went wrong, the lease and any listener that could spend it go
    // with it. Both steps are attempted; a gateway that will not close is not a
    // reason to leave the lease live.
    await abandonLocalSetup({ credential, sessionId: args.sessionId });
    throw error;
  }
}

/**
 * Undo a local setup that failed partway through.
 *
 * Not `endLocalHarnessSession`: there is no supervised tree yet, and there may
 * be no registry record either — the failure can land before registration. What
 * there always is, past this point, is a credential: a lease and the listener
 * holding it, or a runtime login.
 */
async function abandonLocalSetup(args: {
  credential: TurnCredential;
  sessionId: string;
}): Promise<void> {
  try {
    args.credential.gateway?.revoke();
    await args.credential.gateway?.close();
  } catch (error) {
    logger.warn("[local-harness] gateway close during abandoned setup failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  // A no-op unless the failure landed after registration, which is the one
  // window where a record exists for a session that will never run.
  forgetLocalHarnessSession(args.sessionId);
  await args.credential.revoke();
}

/** Run an async function at most once, whatever the caller does. */
function onceAsync(fn: () => Promise<void>): () => Promise<void> {
  let started: Promise<void> | null = null;
  return () => {
    started ??= fn();
    return started;
  };
}
