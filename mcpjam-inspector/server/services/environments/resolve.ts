/**
 * Project-environment launch resolution (reproducibility surfaces).
 *
 * An environment run never trusts browser-supplied server ids: the backend's
 * member-read query `projectEnvironments:resolveEnvironmentForLaunch` returns
 * the closed execution preview for ONE environment revision, and
 * `startTestSuiteRun` re-checks that revision plus the resolved host config and
 * effective server set (the `expectedEnvironment*` echoes) before inserting any
 * run row. So a tool snapshot from one revision can never pair with a Convex
 * run snapshot from another, AND a host-config rotation or attachment edit at
 * an UNCHANGED revision is caught as drift instead of silently executed.
 *
 * This module is target-agnostic — it lives under `services/environments/`,
 * not `services/evals/`, because eval launches and any future reproducibility
 * surface share it. Interactive per-turn resolution is a different contract
 * (live, override-aware) and belongs in a sibling runtime service, not here.
 *
 * Hand-mirrored contract (no codegen; string function refs like the rest of
 * the inspector→Convex surface) and deliberately deploy-skew tolerant: fields a
 * newer backend added are optional here so an older backend still parses.
 */
import type { ConvexHttpClient } from "convex/browser";
import { logger } from "../../utils/logger.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { machineUnattendedLocalHarnesses } from "../../utils/harness/local/run-resources.js";
import { localHarnessCapabilities } from "../evals/runner-capabilities.js";
import { EVAL_SERVER_SKILLS_CAPABILITY, type EvalSkillPreflight } from "../evals/server-skill-manifest.js";
import { hasServiceCredential } from "../service-credential.js";

export type EnvironmentServerSelection =
  | { mode: "selected" | "none" }
  | { mode: "local"; names: string[] }
  | {
      mode: "unresolved";
      references: Array<{ name: string; serverId?: string; reason: string }>;
    };

export interface ResolvedEnvironmentForLaunch {
  evalServerSkills?: EvalSkillPreflight;
  runtimeVenue?: "local" | "hosted";
  environmentRef: {
    environmentId: string;
    name: string;
    revision: number;
    serverSelection?: EnvironmentServerSelection;
  };
  hostId: string;
  hostName?: string;
  /**
   * The host's CURRENT config at resolve time, echoed back as
   * `expectedEnvironmentHostConfigId`. An environment pins a `hostId`, never a
   * config, so a host rotation drifts this preview at an unchanged revision —
   * the revision alone does not make a launch atomic.
   */
  hostConfigId?: string;
  /** The raw closed NON-PLUGIN server selection (Convex ids) — do not substitute. */
  selectedServerIds: string[];
  /**
   * `selectedServerIds` plus the servers contributed by the environment's
   * pinned plugin VERSIONS — the set a run actually connects, and the one
   * echoed back as `expectedEnvironmentServerIds`. Identical to
   * `selectedServerIds` when the environment pins no plugins.
   *
   * Optional for deploy skew only (an older backend omits it); callers fall
   * back to `selectedServerIds`.
   */
  effectiveServerIds?: string[];
  /**
   * Identity + `bundleHash` of every resolved plugin pin, in pin order — the
   * same rows the run snapshot records as
   * `configSnapshot.environmentPluginVersions`.
   */
  pluginVersions?: Array<{
    pluginId: string;
    pluginVersionId: string;
    name: string;
    bundleHash: string;
  }>;
  /**
   * Live-healed connectable projection of `effectiveServerIds`: each id healed
   * to its current live server (delete + re-add-same-name), genuinely-gone
   * servers dropped, deduped by live id, in selection order.
   *
   * Optional for deploy skew, like the fields above — an older backend omits
   * it, which is exactly the case `environmentServerIds` /
   * `environmentServerNames` fall back for. `resolveEnvironmentForLaunch` does
   * NOT require it, so typing it required would give a caller that dereferences
   * `.servers` directly a false guarantee. Note the distinction those helpers
   * turn on: ABSENT means fall back, present-but-`[]` is a real answer.
   */
  servers?: Array<{ serverId: string; name: string }>;
  serverAttachmentId?: string | null;
  /**
   * The environment's pinned computer image, when it pins one. The backend
   * returns it; DECLARED here because a harness run requires a pinned image
   * and the admission gate has to distinguish "this environment pins none"
   * from "nobody looked". An undeclared field survives the cast this module
   * does today, but only by accident — the next reader adding a projection
   * would drop it silently.
   */
  computerEnvironmentId?: string;
  /**
   * The environment's own model OVERRIDE, verbatim (absent ⇒ it inherits the
   * host's model). Declared for the same reason as `computerEnvironmentId`:
   * the eval dry run judges the harness gate on the model the run will
   * actually use, which is this override when one is set.
   */
  modelId?: string;
  /**
   * The model that will run: the override, else the host's model. The current
   * backend refuses to resolve an environment with no model
   * (`ENV_MODEL_REQUIRED`), so it is present there. BOTH model fields absent
   * means a backend that predates them (deploy skew); `modelSource: 'none'`,
   * or a present but empty `effectiveModelId`, means the environment has no
   * model — see `assertEnvironmentQuickRunModel`.
   */
  effectiveModelId?: string;
  /** Where {@link effectiveModelId} came from. */
  modelSource?: "environment" | "host" | "none";
}

/**
 * Server IDs for manager priming / connection / lookup. The eval manager keys
 * every server by its Convex server ID (`createAuthorizedManager` →
 * `effectiveAuthByServerId`), so both the manager batch and
 * `resolveServerIdsOrThrow` must use IDs, never names. Prefer the live-healed
 * `servers[].serverId` (delete + re-add-same-name resolves to the current id
 * and matches the batch we connect).
 *
 * PRESENCE, not length, selects the healed projection. A present `[]` is a real
 * answer — every stored edge was genuinely removed during live healing — and
 * must stay empty; treating it as "missing" would resurrect the stored ids and
 * connect servers the environment no longer resolves to. Only a backend that
 * omits the field entirely (deploy skew) falls through, and then to
 * `effectiveServerIds` before `selectedServerIds`, because the latter excludes
 * plugin-contributed servers.
 */
export function environmentServerIds(
  resolved: ResolvedEnvironmentForLaunch,
): string[] {
  return Array.isArray(resolved.servers)
    ? resolved.servers.map((s) => s.serverId)
    : resolved.effectiveServerIds ?? resolved.selectedServerIds;
}

/**
 * Display names aligned by index with {@link environmentServerIds}, for the
 * manager's `serverNames` projection. Empty when the backend omits the healed
 * projection (the manager then falls back to showing the server id).
 */
export function environmentServerNames(
  resolved: ResolvedEnvironmentForLaunch,
): string[] {
  return Array.isArray(resolved.servers)
    ? resolved.servers.map((s) => s.name)
    : [];
}

/**
 * Connectable refs for a manager that may key its servers by DISPLAY NAME.
 *
 * An environment resolves Convex server IDs, but `/api/mcp` managers register
 * each server under its display name (see the `managerKey` note in
 * `local-server-resolver.ts`) — so on the local route every id misses and an
 * env-backed run reports a connected server as "not connected". Falls back to
 * the healed name ONLY for an id the manager doesn't hold: hosted managers key
 * by id and resolve exactly as before, and a server that is genuinely absent
 * still fails to resolve, now under the name a human recognizes.
 */
export function environmentServerRefsForManager(
  resolved: ResolvedEnvironmentForLaunch,
  manager: { hasServer(serverId: string): boolean },
): string[] {
  const serverIds = environmentServerIds(resolved);
  const serverNames = environmentServerNames(resolved);
  const refs = serverIds.map((serverId, index) =>
    manager.hasServer(serverId) ? serverId : serverNames[index] ?? serverId,
  );
  const selection = resolved.environmentRef.serverSelection;
  if (selection?.mode === "local") {
    if (resolved.runtimeVenue !== "local") {
      throw new WebRouteError(
        409,
        ErrorCode.CONFLICT,
        "This environment requires a local runner.",
      );
    }
    // The caller resolves each ref against its authorized local manager;
    // missing local servers fail before run reservation and execution.
    refs.push(...selection.names);
  }
  return [...new Set(refs)];
}

/**
 * The effective server set to echo as `expectedEnvironmentServerIds`. This is
 * the STORED closed set the backend compares against, so it is deliberately
 * NOT the live-healed projection: the backend's drift check re-derives the same
 * stored set, and echoing healed ids would read as drift on any server that had
 * been delete-and-re-added. Falls back for deploy skew.
 */
export function environmentEffectiveServerIds(
  resolved: ResolvedEnvironmentForLaunch,
): string[] {
  return resolved.effectiveServerIds ?? resolved.selectedServerIds;
}

/**
 * The eval launch rule: an eval run connects the server group selected on the
 * environment (plus its explicit plugin pins) and NOTHING else. Passed by every
 * eval launch and generation site, and by no other caller — the generic
 * environment preview, journeys and scenarios keep inheriting the client's own
 * servers. One constant so those sites cannot drift from each other, or from
 * the value `startTestSuiteRun` hard-codes: the preflight and the mutation must
 * resolve the same set or the launch fails its drift check.
 */
export const EVAL_LAUNCH_SERVER_SOURCE = "environment_only" as const;

/** One line per process, not per failed launch. */
let loggedServerSourceDowngrade = false;

export async function resolveEnvironmentForLaunch(
  convexClient: ConvexHttpClient,
  { suiteServerSkills, ...rawArgs }: {
    projectId: string;
    environmentId: string;
    serverSource?: typeof EVAL_LAUNCH_SERVER_SOURCE;
    runtimeVenue?: "local" | "hosted";
    /** The launch's own declaration, when it has made one. */
    runnerCapabilities?: readonly string[];
    suiteServerSkills?: boolean;
    /**
     * GitHub check runs replace every server, so a deleted group server is not
     * refused and the group comes back as stored: its ids may name deleted
     * servers, so never connect them.
     */
    serversReplaced?: boolean;
  },
): Promise<ResolvedEnvironmentForLaunch> {
  // A local preview says which harnesses this runner can run here, so the
  // backend narrows the venue exactly as the launch will (`localHarnessOnly`).
  // Before a launch has checked the account, the machine's own set: never
  // narrower than what the launch will declare.
  const localCapabilities = rawArgs.runtimeVenue === "local"
    ? localHarnessCapabilities(machineUnattendedLocalHarnesses())
    : [];
  const capabilities = [
    ...(rawArgs.runnerCapabilities ?? localCapabilities),
    ...(suiteServerSkills && hasServiceCredential() ? [EVAL_SERVER_SKILLS_CAPABILITY] : []),
  ];
  const args = capabilities.length > 0
    ? { ...rawArgs, runnerCapabilities: capabilities }
    : rawArgs;
  let raw: unknown;
  try {
    raw = await convexClient.query(
      "projectEnvironments:resolveEnvironmentForLaunch" as any,
      args,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/could not find public function/i.test(message)) {
      // Deploy-order skew: the P0.1 backend contract isn't deployed yet.
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "This deployment cannot resolve project environments yet. Retry after the backend deploys.",
      );
    }
    // DEPLOY SKEW, the other direction: this inspector knows `serverSource` and
    // the backend does not, so its validator refuses the whole query rather
    // than ignoring an unknown field. Retrying once without it gives an older
    // backend its old behavior instead of failing every environment eval
    // launch. Matched on the validator's own wording, and only when we actually
    // sent the field — never a blanket retry.
    if (
      args.runnerCapabilities &&
      /Object contains extra field [`'"]?runnerCapabilities(?:[`'"]|\b)/i.test(
        message,
      )
    ) {
      // Deploy skew: a backend that predates per-harness local admission.
      // It narrows to Claude Code by itself, which is what it did before.
      const { runnerCapabilities: _dropped, ...older } = args;
      raw = await convexClient.query(
        "projectEnvironments:resolveEnvironmentForLaunch" as any,
        older,
      );
    } else if (
      args.serverSource &&
      /Object contains extra field [`'"]?serverSource(?:[`'"]|\b)/i.test(
        message,
      )
    ) {
      if (!loggedServerSourceDowngrade) {
        loggedServerSourceDowngrade = true;
        logger.warn(
          "[evals] Backend does not accept serverSource yet; eval launches fall back to the client's own servers until it deploys.",
        );
      }
      raw = await convexClient.query(
        "projectEnvironments:resolveEnvironmentForLaunch" as any,
        { projectId: args.projectId, environmentId: args.environmentId },
      );
    } else {
      throw error;
    }
  }
  const resolved = raw as ResolvedEnvironmentForLaunch | null;
  if (
    !resolved ||
    !resolved.environmentRef ||
    typeof resolved.environmentRef.revision !== "number" ||
    !Array.isArray(resolved.selectedServerIds)
  ) {
    throw new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      "Environment not found (it may have been archived). Update the suite's environments and retry.",
    );
  }
  return {
    ...resolved,
    ...(args.runtimeVenue ? { runtimeVenue: args.runtimeVenue } : {}),
  };
}

/**
 * True when a `startTestSuiteRun` rejection is one of the backend's structured
 * environment preconditions failing — either the revision moved
 * (`ENV_REVISION_CONFLICT`) or the environment resolved differently at an
 * unchanged revision (`ENV_HOST_DRIFT`: the host rotated its config, or the
 * pinned attachment's server set changed). Both mean the same thing to a
 * caller — the run we prepared is not the run we would have started — so both
 * map to the same 409.
 *
 * Matched on the ConvexError data code with a message fallback (wire-tolerant
 * across backend renames).
 */
export function isEnvironmentLaunchConflict(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data;
  if (data && typeof data === "object") {
    const code = (data as { code?: unknown }).code;
    if (
      code === "ENV_REVISION_CONFLICT" ||
      code === "ENV_HOST_DRIFT" ||
      code === "CONFLICT"
    ) {
      return true;
    }
  }
  const message =
    typeof data === "string"
      ? data
      : error instanceof Error
      ? error.message
      : "";
  return (
    /environment/i.test(message) && /revision|conflict|drift/i.test(message)
  );
}

/** Which precondition failed, for a message that names the actual cause. */
function environmentConflictKind(error: unknown): "drift" | "revision" {
  const data = (error as { data?: unknown } | null)?.data;
  if (data && typeof data === "object") {
    if ((data as { code?: unknown }).code === "ENV_HOST_DRIFT") return "drift";
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /drift/i.test(message) ? "drift" : "revision";
}

/**
 * The 409 for an environment that cannot name a model to run, or null when
 * `error` is something else.
 *
 * The backend refuses a headless launch whose environment resolves to no model
 * — no override on the environment, none pinned on its client — with a
 * structured `ENV_MODEL_REQUIRED`. Untranslated, that reaches an eval caller as
 * a bare Convex rejection, which reads as an internal fault rather than as the
 * one-field misconfiguration it is.
 *
 * Shaped to match the v1 environments resolve route byte for byte (`code` +
 * the backend's `details` + a stable `reason` slug), so a caller branching on
 * `details.reason` gets the same answer whichever surface refused it. Returns
 * null rather than throwing so call sites read as one line next to the other
 * translations.
 */
/**
 * Every OTHER structured refusal `startTestSuiteRun` can raise before it
 * creates anything: a bad `ephemeralEnvironment` request, an environment that
 * is not a suite member, an ambiguous multi-environment launch, and the
 * resolver's own cross-project / archived / missing verdicts.
 *
 * Without this they reach the caller as `500 "Server Error"`. The backend
 * deliberately raises `ConvexError` for these so the reason SURVIVES
 * production redaction — Convex redacts a plain `Error`'s message and keeps a
 * `ConvexError`'s data — and then the launch path threw the whole thing away
 * by rethrowing it raw into the generic handler. Converting the throw and not
 * translating it buys nothing: the caller still cannot tell "you named an
 * environment this suite does not have" from "the server broke".
 *
 * Codes, not prose: the message is the backend's and is forwarded verbatim,
 * but the branch is on `code`, so rewording a backend message cannot silently
 * change which status a caller sees.
 *
 * Returns null for anything unrecognized, so a genuinely unknown failure stays
 * a logged 500 rather than being relabelled as the caller's mistake.
 */
const LAUNCH_REJECTION_STATUS: Record<string, 400 | 404> = {
  // Malformed request: the argument combination cannot mean anything.
  VALIDATION: 400,
  // Named an environment the suite does not have, or named none when the
  // suite has several. Both are fixable by the caller, and naming the id back
  // reveals nothing they did not already send.
  ENV_NOT_A_MEMBER: 400,
  ENV_AMBIGUOUS: 400,
  // Archived is a state the caller can see and undo; cross-project and
  // not-found both answer 404, so a probe cannot use this route to learn
  // whether an id exists in someone else's project.
  ENV_ARCHIVED: 400,
  ENV_CROSS_PROJECT: 404,
  ENV_NOT_FOUND: 404,
  // The client pins a saved browser profile the launcher cannot use. The
  // backend's message names the client, never the profile id.
  BROWSER_PROFILE_NOT_DELIVERABLE: 400,
};

export function environmentLaunchRejectionError(
  error: unknown,
): WebRouteError | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
  const code = typeof record.code === "string" ? record.code : undefined;
  if (!code) return null;
  const status = LAUNCH_REJECTION_STATUS[code];
  if (!status) return null;
  // The 404s collapse ENTIRELY — one message, one code, one reason, no backend
  // details — because collapsing only the STATUS does not collapse anything a
  // caller reads. Forwarding "Environment belongs to a different project"
  // under `ENV_CROSS_PROJECT` next to "Environment not found" under
  // `ENV_NOT_FOUND` lets someone submit an arbitrary id and learn which
  // project it lives in, which is the enumeration answering 404 was meant to
  // prevent, reintroduced one field lower. Matches how the shared Convex
  // translator answers every 404: the resource noun, and nothing else.
  if (status === 404) {
    return new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      "Environment not found",
      {
        code: "ENV_NOT_FOUND",
        reason: "env_not_found",
      },
    );
  }
  const message =
    typeof record.message === "string" && record.message.trim()
      ? record.message
      : "This eval run could not be started as requested.";
  const details =
    record.details &&
    typeof record.details === "object" &&
    !Array.isArray(record.details)
      ? (record.details as Record<string, unknown>)
      : {};
  return new WebRouteError(status, ErrorCode.VALIDATION_ERROR, message, {
    code,
    ...details,
    reason: code.toLowerCase(),
  });
}

export function environmentModelRequiredError(
  error: unknown,
): WebRouteError | null {
  const data = (error as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
  if (record.code !== "ENV_MODEL_REQUIRED") return null;
  const message =
    typeof record.message === "string" && record.message.trim()
      ? record.message
      : "This environment has no model to run. Set a model on the environment, or pin one on its client.";
  const details =
    record.details &&
    typeof record.details === "object" &&
    !Array.isArray(record.details)
      ? (record.details as Record<string, unknown>)
      : {};
  return new WebRouteError(409, ErrorCode.CONFLICT, message, {
    code: "ENV_MODEL_REQUIRED",
    ...details,
    reason: "environment_model_required",
  });
}

/**
 * The readable 409 interactive callers surface. Drift gets its own wording
 * because the fix is different: a revision conflict means someone edited the
 * environment, while drift means the environment is unchanged but what it
 * points AT moved (host config rotated, or the pinned server group was
 * edited) — telling a user to "reload the environment" would be misleading.
 */
export function environmentLaunchConflictError(error?: unknown): WebRouteError {
  const message =
    error !== undefined && environmentConflictKind(error) === "drift"
      ? "This environment's host or server group changed while the run was being prepared. Retry the run."
      : "The environment changed. Retry the run.";
  return new WebRouteError(
    409,
    ErrorCode.ENVIRONMENT_REVISION_CONFLICT,
    message,
  );
}

/**
 * Map a launch-resolution failure onto the public envelope. The environment
 * exists and is readable, but cannot currently produce a runnable
 * configuration (a pinned plugin was disabled, the host was deleted, a selected
 * server group is gone) — that is a 409 conflict, not bad input, and the
 * machine-readable `ENV_*` code rides along in `details` so callers can branch
 * on the reason. Mirrors `/v1/projects/:p/environments/:e/resolve`.
 *
 * Lives here rather than on one route because EVERY eval launch surface needs
 * it. An untranslated ConvexError reaches `mapRuntimeError` as an unrecognized
 * failure and leaves as a 500, which the 5xx monitors count as an MCPJam fault
 * — that is the 500 the hosted run route answered, having no translation.
 */
export function translateEnvironmentResolveError(error: unknown): unknown {
  if (error instanceof WebRouteError) return error;
  const data = (error as { data?: unknown } | null)?.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const code = (data as { code?: unknown }).code;
    const message = (data as { message?: unknown }).message;
    if (typeof code === "string" && code.startsWith("ENV_")) {
      if (code === "ENV_NOT_FOUND" || code === "ENV_CROSS_PROJECT") {
        return new WebRouteError(
          404,
          ErrorCode.NOT_FOUND,
          "Environment not found",
        );
      }
      return new WebRouteError(
        409,
        ErrorCode.CONFLICT,
        typeof message === "string"
          ? message
          : "Environment cannot be launched right now.",
        { code },
      );
    }
  }
  return error;
}
