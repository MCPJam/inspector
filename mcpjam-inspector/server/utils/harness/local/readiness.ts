/** Shared setup and launch authorization for every local harness surface. */
import { ConvexHttpClient } from "convex/browser";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { HOSTED_MODE, LOCAL_HARNESS_ENABLED } from "../../../config.js";
import { resolveLocalHarnessActor, type LocalHarnessActor } from "./acting-user.js";
import { authorizeLocalHarness, readLocalHarnessConsentState } from "./authorization.js";
import { LOCAL_FOLDER_CONSENT_REVOKED } from "../../../../shared/local-harness-consent-terms.js";
import { getLocalMachineId, grantLocalHarnessConsent, registerWorkspaceGrant, resolveWorkspaceGrant, type HarnessGrantBinding, type MintedHarnessGrant } from "./grants.js";
import { rememberLaunchCredentials, reusableLaunchCredentials } from "./launch-credentials.js";
import { expectedPackFor, readRuntimeInstallStatus, installRuntimePack, startRuntimeInstall, startBackgroundRuntimeUpdate, manifestWithExpectedBundleDigest, MANUAL_UPDATES_MESSAGE } from "./runtime-install.js";
import { readLocalRuntimeUpdatePolicy, type RuntimeInstallTrigger } from "./runtime-update-policy.js";
import { noteRuntimeMetricsActor } from "./runtime-metrics.js";
import { refreshRevocations } from "./runtime-revocation.js";
import { logger } from "../../logger.js";
import { resolveManagedBundle } from "./runtime-identity.js";
import { LOCAL_HARNESS_MANIFEST } from "./compatibility.js";
import { localHarnessManifestsForDevelopment } from "./availability.js";
import { currentLocalPlatform, localPackTarget, LOCAL_HARNESS_POLICY_VERSION, type SupportedLocalHarnessId } from "./targets.js";
import { readLocalInstanceIdentity, setRegisteredKeyId } from "./instance-key.js";
import { registerLocalInstance } from "../harness-model-broker.js";
import { noteTurnRuntimeStatus } from "./turn-runtime-status.js";
import { invalidateLocalTurnParks } from "./approval-park.js";
import { compareLocalHarnessConsent, localHarnessConsentTerms } from "./consent-terms.js";
import type { LocalHarnessConsentExpectations } from "../../../../shared/local-harness-consent-terms.js";

import { evaluateLocalHarnessRollout, localHarnessRolloutAnswer } from "../../analytics.js";
import { resolveFeatureFlagSource } from "../../feature-flag-source.js";
import { localHarnessRolloutFlag } from "../../../../shared/harness-descriptors.js";
import { harnessDisplayName } from "../../../../shared/harness-model-support.js";
import { DEFAULT_LOCAL_HARNESS_ID } from "./runtimes/index.js";

import type { LocalHarnessExecutionTarget } from "./local-turn.js";
import { headlessLocalHarness } from "./headless.js";

/** How long PostHog's yes stands for one member and harness. */
const ROLLOUT_ANSWER_TTL_MS = 60_000;
const rolloutEnabledUntil = new Map<string, number>();

/** Test seam: forget every kept rollout answer. */
export function resetLocalHarnessRolloutForTests(): void {
  rolloutEnabledUntil.clear();
}

/**
 * The member's rollout for this harness, asked of PostHog at most once a
 * minute while it says yes; every turn used to ask twice. Only a yes is
 * kept: a no, or a failure to ask (which reads as no), is asked again next
 * time, so one failed request never locks a member out for the minute. A
 * rollback reaches a member within the minute, and the kill switch and the
 * member's authorization are still read on every turn.
 */
export async function localHarnessRolloutEnabled(subject: string, email: string | undefined, harnessId: SupportedLocalHarnessId): Promise<boolean> {
  const flag = localHarnessRolloutFlag(harnessId);
  const key = JSON.stringify([flag, subject, email ?? null]);
  if ((rolloutEnabledUntil.get(key) ?? 0) > Date.now()) return true;
  const enabled = await evaluateLocalHarnessRollout(subject, email, flag);
  const now = Date.now();
  for (const [kept, until] of rolloutEnabledUntil) if (until <= now) rolloutEnabledUntil.delete(kept);
  if (enabled) rolloutEnabledUntil.set(key, now + ROLLOUT_ANSWER_TTL_MS);
  else rolloutEnabledUntil.delete(key);
  return enabled;
}

export function localHarnessBackend(bearer: string) {
  const url = process.env.CONVEX_URL;
  if (!url) throw new Error("CONVEX_URL is not configured");
  const client = new ConvexHttpClient(url);
  client.setAuth(bearer.replace(/^Bearer\s+/i, ""));
  return client;
}
export async function verifyLocalHarnessMember(bearer: string, projectId: string, trustedActor?: LocalHarnessActor, harnessId: SupportedLocalHarnessId = DEFAULT_LOCAL_HARNESS_ID) {
  const name = harnessDisplayName(harnessId);
  if (HOSTED_MODE || !LOCAL_HARNESS_ENABLED) throw new Error(`Local ${name} is unavailable on this server`);
  const actor = trustedActor ? { ok: true as const, actor: trustedActor } : await resolveLocalHarnessActor({ authorizationHeader: `Bearer ${bearer.replace(/^Bearer\s+/i, "")}`, contextCredential: null });
  if (!actor.ok) throw new Error(actor.message);
  const client = localHarnessBackend(bearer);
  const [projects, user] = await Promise.all([
    client.query("projects:getMyProjects" as never, {}),
    client.query("users:getCurrentUser" as never, {}),
  ]) as [Array<{ _id: string }>, { email?: string; externalId?: string } | null];
  if (trustedActor && user?.externalId !== trustedActor.subject) throw new Error("Background execution identity changed");
  if (!Array.isArray(projects) || !projects.some(p => String(p._id) === projectId)) throw new Error("Project membership is required for local execution");
  if (!(await localHarnessRolloutEnabled(actor.actor.subject, user?.email, harnessId))) throw new Error(`Local ${name} is not available for this account yet`);
  return actor.actor;
}

/**
 * A headless run's member (`headless.ts`): the subject of its caller's CLI
 * login, whose `/api/v1` project and lease already proved the membership a
 * signed-in Inspector asks Convex for. The kill switch and the rollout still
 * apply, as they do to every turn.
 */
async function verifyHeadlessMember(projectId: string, harnessId: SupportedLocalHarnessId) {
  const run = headlessLocalHarness()!;
  const name = harnessDisplayName(harnessId);
  if (HOSTED_MODE || !LOCAL_HARNESS_ENABLED) throw new Error(`Local ${name} is unavailable on this server`);
  if (run.projectId !== projectId) throw new Error("Project membership is required for local execution");
  if (!(await localHarnessRolloutEnabled(run.actor.subject, run.email, harnessId))) throw new Error(`Local ${name} is not available for this account yet`);
  return run.actor;
}

export class LocalRuntimePreparingError extends Error {}
export class LocalFolderConsentRevokedError extends Error {
  readonly code = LOCAL_FOLDER_CONSENT_REVOKED;
  constructor() {
    super("Local folder consent was revoked. Re-authorize the folder to continue.");
  }
}
export class LocalAutoApproveConsentRequiredError extends Error {
  readonly status = "auto-approve-consent-required";
  constructor() { super("Allow commands without asking before turning Tool Approval off on this computer."); }
}

export async function setupLocalHarness(args: { bearer: string; projectId: string; workspaceGrantId?: string; waitForInstall?: boolean; harnessId?: SupportedLocalHarnessId; expect?: LocalHarnessConsentExpectations; signal?: AbortSignal; analyticsAllowed?: boolean }) {
  const harnessId = args.harnessId ?? DEFAULT_LOCAL_HARNESS_ID;
  const actor = await verifyLocalHarnessMember(args.bearer, args.projectId, undefined, harnessId);
  const machineId = await getLocalMachineId();
  if (args.expect) {
    const status = await readRuntimeInstallStatus({ harnessId });
    const target = localPackTarget();
    const pack = status.state === "ready"
      ? { packVersion: status.packVersion, treeDigest: status.digest }
      : target && expectedPackFor(harnessId, target);
    if (!pack) throw new Error("No local runtime is available for this computer.");
    const conflict = compareLocalHarnessConsent(args.expect, localHarnessConsentTerms(machineId, pack));
    if (conflict) throw conflict;
  }
  let workspaceGrantId = args.workspaceGrantId;
  if (workspaceGrantId !== undefined) {
    const workspace = await resolveWorkspaceGrant(workspaceGrantId);
    if (!workspace.ok) throw new Error(workspace.message);
  } else {
    const path = join(homedir(), ".mcpjam", "harness-workspaces", createHash("sha256").update(args.projectId).digest("hex").slice(0, 24));
    await mkdir(path, { recursive: true, mode: 0o700 });
    const workspace = await registerWorkspaceGrant(path);
    if (!workspace.ok) throw new Error(workspace.message);
    workspaceGrantId = workspace.grant.workspaceGrantId;
  }
  const targetArgs = {
    bearer: args.bearer,
    projectId: args.projectId,
    waitForInstall: args.waitForInstall,
    workspaceGrantId,
    harnessId,
    scope: "attended",
    analyticsAllowed: args.analyticsAllowed,
    // An explicit setup gesture bypasses background retry backoff.
    trigger: "gesture",
  } satisfies LocalHarnessTargetOptions;
  if (args.expect) {
    return resolveLocalHarnessTarget(targetArgs, { workspaceGrantId, expectations: args.expect, signal: args.signal });
  }
  // Add client and Evals can resume their default setup via durable authorization.
  await authorizeLocalHarness({ userId: actor.userId, machineId, projectId: args.projectId, workspaceGrantId, harnessId });
  return ensureLocalHarnessTarget(targetArgs);
}

interface LocalHarnessTargetOptions {
  bearer: string; projectId: string; scope: "attended" | "unattended";
  /** Folder just authorized by setup, or registered scratch space from a trusted scheduler. */
  workspaceGrantId?: string;
  waitForInstall?: boolean;
  requireToolApproval?: boolean;
  /** Verified once at the signed-in launch; only trusted schedulers pass this. */
  trustedActor?: LocalHarnessActor;
  /** Which local harness. Each has its own runtime, rollout flag and durable
   *  authorization; one never borrows another's. */
  harnessId?: SupportedLocalHarnessId;
  /** What asked: `gesture` for an explicit setup; background renewals default
   *  to `readiness`, which backs off after a failed attempt. */
  trigger?: RuntimeInstallTrigger;
  /** A chat turn: reuse the registration and grant an earlier turn minted for
   *  the same terms while the grant is good (`launch-credentials.ts`). */
  reuseCredentials?: boolean;
  /** The request's analytics answer; absent when no request is at hand. */
  analyticsAllowed?: boolean;
}

export function ensureLocalHarnessTarget(args: LocalHarnessTargetOptions) {
  return resolveLocalHarnessTarget(args);
}

async function resolveLocalHarnessTarget(
  args: LocalHarnessTargetOptions,
  setup?: { workspaceGrantId: string; expectations: LocalHarnessConsentExpectations; signal?: AbortSignal },
) {
  const harnessId = args.harnessId ?? DEFAULT_LOCAL_HARNESS_ID;
  const name = harnessDisplayName(harnessId);
  const headless = headlessLocalHarness() !== undefined && !setup;
  const actor = headless
    ? await verifyHeadlessMember(args.projectId, harnessId)
    : await verifyLocalHarnessMember(args.bearer, args.projectId, args.trustedActor, harnessId);
  const machineId = await getLocalMachineId();
  setup?.signal?.throwIfAborted();
  const consent = setup ? null : await readLocalHarnessConsentState(actor.userId, machineId, args.projectId, harnessId);
  if (consent?.revoked) throw new LocalFolderConsentRevokedError();
  const authorization = consent?.authorization;
  if (!setup && !authorization) throw new Error(`Set up ${name} from Add client to allow it to run on this computer`);
  if (args.scope === "attended" && args.requireToolApproval === false && !authorization?.autoApproveAcknowledgedAt) {
    throw new LocalAutoApproveConsentRequiredError();
  }
  noteRuntimeMetricsActor(actor.subject, args.analyticsAllowed);
  // Selection reads revocations from the cache only. Keep it fresh for an
  // Inspector that runs for days on its desired pack (rate-limited; never
  // awaited here, so a turn is not delayed — the next readiness check sees it).
  void refreshRevocations().catch(() => {});
  // The runtime this build SELECTS: its desired pack, or — while a newer
  // desired pack downloads and probes, or after a rollback — the permitted
  // previous one. A turn never waits on a download it does not need.
  let status = await readRuntimeInstallStatus({ harnessId });
  if (status.state === "ready") {
    if (status.role === "permitted" && !setup) {
      // Not awaited: the session goes ahead on the previous pack, and the
      // install (policy, revocation and backoff permitting) runs beside it.
      void startBackgroundRuntimeUpdate(harnessId).catch((error) =>
        logger.debug("[local-harness] background runtime update did not start", { message: String(error) }),
      );
    }
  } else if (status.state !== "revoked") {
    // Nothing selectable is installed: a first-time install, the one case
    // that waits (with progress, through the 202 the route answers).
    if ((await readLocalRuntimeUpdatePolicy()).policy === "manual") throw new Error(MANUAL_UPDATES_MESSAGE);
    const installOptions = {
      harnessId,
      trigger: args.trigger ?? "readiness",
      ...(setup && { expectedPack: { packVersion: setup.expectations.packVersion, treeDigest: setup.expectations.treeDigest } }),
    } satisfies Parameters<typeof startRuntimeInstall>[0];
    if (args.waitForInstall === false) {
      const started = await startRuntimeInstall(installOptions);
      if (started.kind !== "ready" && started.kind !== "refused") throw new LocalRuntimePreparingError(`Installing ${name}`);
      status = started.kind === "ready" ? await readRuntimeInstallStatus({ harnessId }) : started.status;
    } else status = await installRuntimePack(installOptions);
  }
  // Runtimes kept between turns on a pack this build no longer selects
  // (revoked, replaced, or none usable) end now, not at their next turn.
  const selected = status;
  void invalidateLocalTurnParks("runtime-update", {
    which: (kept) => kept.harnessId === harnessId && (selected.state !== "ready" || kept.runtimeDigest !== selected.digest),
  });
  if (status.state === "revoked") throw new Error(status.message);
  if (status.state !== "ready") throw new Error(`${name} installation is ${status.state}. Retry setup when the runtime is available.`);
  if (setup) {
    const conflict = compareLocalHarnessConsent(setup.expectations, localHarnessConsentTerms(machineId, {
      packVersion: status.packVersion,
      treeDigest: status.digest,
    }));
    if (conflict) throw conflict;
  }
  const platform = currentLocalPlatform(process.platform);
  if (!platform) throw new Error(`This platform is not supported by local ${name}`);
  const runtime = await resolveManagedBundle({
    manifest: manifestWithExpectedBundleDigest(localHarnessManifestsForDevelopment(LOCAL_HARNESS_MANIFEST)[harnessId]!, harnessId, localPackTarget(), status.digest),
    runtimeRoot: status.runtimeRoot, platform,
  });
  if (!runtime.ok) throw new Error(runtime.message);
  const workspaceGrantId = setup?.workspaceGrantId ?? args.workspaceGrantId ?? authorization?.workspaceGrantId;
  if (!workspaceGrantId) throw new Error(`Choose a folder to set up local ${name}`);
  const workspace = await resolveWorkspaceGrant(workspaceGrantId);
  if (!workspace.ok) throw new Error(workspace.message);
  const identity = await readLocalInstanceIdentity();
  const permissionProfile = args.scope === "unattended" ? "unrestricted" : "workspace-edits";
  const binding: HarnessGrantBinding = {
    userId: actor.userId, machineId, projectId: args.projectId, workspaceGrantId,
    harnessId, targetKind: "local-native", runtimeId: runtime.runtime.runtimeId,
    permissionProfile, policyVersion: LOCAL_HARNESS_POLICY_VERSION, scope: args.scope,
  };
  const reuse = args.reuseCredentials === true && !args.trustedActor;
  setup?.signal?.throwIfAborted();
  const reused = reuse ? await reusableLaunchCredentials(binding, identity.publicKey) : null;
  let granted: MintedHarnessGrant;
  if (reused) {
    // This member's key id, should another member have registered since.
    setRegisteredKeyId(reused.keyId);
    granted = reused.grant;
  } else {
    let keyId: string | null = null;
    // Detached work reuses the instance registered by the original member setup.
    if (args.trustedActor) {
      if (!identity.keyId) throw new Error(`Reopen ${name} from Playground before starting local background work`);
    } else if (!headless) {
      // This instance's key signs a signed-in member's model calls; a
      // headless run's go on its caller's lease (`headless.ts`).
      const registration = await registerLocalInstance({ machineId, publicKey: identity.publicKey, bearer: args.bearer });
      if (!registration.ok) throw new Error(registration.error);
      setRegisteredKeyId(registration.keyId);
      keyId = registration.keyId;
    }
    granted = await grantLocalHarnessConsent(binding, { ttlMs: args.scope === "attended" ? 15 * 60_000 : 12 * 60 * 60_000 });
    if (reuse && keyId !== null) rememberLaunchCredentials(binding, identity.publicKey, { keyId, grant: granted });
  }
  // A 202 or a failed verification leaves no new authorization for automatic
  // readiness to pick up. Only a completed setup saves the user's choice.
  if (setup) {
    await authorizeLocalHarness({ userId: actor.userId, machineId, projectId: args.projectId, workspaceGrantId, harnessId }, setup.signal);
  }
  const target = {
    kind: "local-native", machineId, workspaceGrantId, runtimeId: runtime.runtime.runtimeId,
    permissionProfile, policyVersion: LOCAL_HARNESS_POLICY_VERSION, grantToken: granted.token, actingUserId: actor.userId,
  } satisfies LocalHarnessExecutionTarget;
  // The turn this target is for prepares from the same selection rather
  // than reading it a second time (`turn-runtime-status.ts`).
  noteTurnRuntimeStatus(target, status);
  return { grantId: granted.grantId, expiresAt: granted.expiresAt,
    workspaceDisplayRoot: (workspace.canonicalPath === homedir() || workspace.canonicalPath.startsWith(`${homedir()}${sep}`)) ? `~${workspace.canonicalPath.slice(homedir().length)}` : workspace.canonicalPath,
    runtime: { runtimeId: runtime.runtime.runtimeId, adapterVersion: runtime.runtime.adapterVersion, digest: runtime.runtime.digest, packVersion: status.packVersion },
    target };
}

/**
 * The signed-in member behind `bearer` and their durable authorization of
 * `harnessId` for `projectId` on this machine. Null when no member can be
 * established from the bearer: a guest, an API key, or no AuthKit here.
 */
async function readLocalHarnessMember(bearer: string, projectId: string | undefined, harnessId: SupportedLocalHarnessId) {
  const actor = await resolveLocalHarnessActor({ authorizationHeader: `Bearer ${bearer.replace(/^Bearer\s+/i, "")}`, contextCredential: null });
  if (!actor.ok) return null;
  const consent = projectId
    ? await readLocalHarnessConsentState(actor.actor.userId, await getLocalMachineId(), projectId, harnessId)
    : null;
  return { actor: actor.actor, authorized: consent?.authorization, revoked: consent?.revoked };
}

export async function localFolderConsentWasRevoked(bearer: string, projectId: string, harnessId: SupportedLocalHarnessId): Promise<boolean> {
  return (await readLocalHarnessMember(bearer, projectId, harnessId))?.revoked === true;
}

async function memberEmail(bearer: string): Promise<string | undefined> {
  const user = await localHarnessBackend(bearer).query("users:getCurrentUser" as never, {}) as { email?: string } | null;
  return user?.email;
}

/** Account eligibility is checked with backend-verified properties, never renderer flags. */
export async function localHarnessAccountEnabled(bearer: string | undefined, projectId?: string, harnessId: SupportedLocalHarnessId = DEFAULT_LOCAL_HARNESS_ID): Promise<boolean> {
  if (!bearer || HOSTED_MODE || !LOCAL_HARNESS_ENABLED) return false;
  const member = await readLocalHarnessMember(bearer, projectId, harnessId);
  if (!member || (projectId && !member.authorized)) return false;
  const { actor, authorized } = member;
  try {
    const enabled = await localHarnessRolloutEnabled(actor.subject, await memberEmail(bearer), harnessId);
    if (authorized && !enabled) throw new Error(`Local ${harnessDisplayName(harnessId)} authorization could not be verified. Retry when access is available.`);
    return enabled;
  } catch (error) {
    if (authorized) throw error;
    return false;
  }
}

/**
 * Why the account check refused, in the terms a refusal's text needs:
 * - `actor-refused`: no member identity here (signing in again won't help);
 * - `flags-off`: telemetry is off and no fixed flag answers are configured;
 * - `rollout-unknown`: the rollout request failed;
 * - `not-rolled-out`: this member's account isn't in the harness's rollout;
 * - `not-set-up`: in the rollout, without this project's authorization here.
 */
export type LocalHarnessMemberRefusal = "actor-refused" | "flags-off" | "rollout-unknown" | "not-rolled-out" | "not-set-up";

/**
 * Asked only after a refusal, never on a launch's own path. The rollout is
 * read as its own answer so a failed request or a switched-off flag source is
 * never mistaken for "outside the rollout", and only a member the Playground
 * would offer setup to is told to set it up. Null when nothing refuses.
 */
export async function localHarnessMemberRefusal(
  bearer: string | undefined,
  projectId: string | undefined,
  harnessId: SupportedLocalHarnessId,
): Promise<LocalHarnessMemberRefusal | null> {
  const member = bearer ? await readLocalHarnessMember(bearer, projectId, harnessId) : null;
  if (!bearer || !member) return "actor-refused";
  if (resolveFeatureFlagSource().kind === "off") return "flags-off";
  let rollout: boolean | undefined;
  try {
    rollout = await localHarnessRolloutAnswer(member.actor.subject, await memberEmail(bearer), localHarnessRolloutFlag(harnessId));
  } catch (error) {
    logger.warn("[local-harness] could not read the rollout for a refusal", {
      harnessId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (rollout === undefined) return "rollout-unknown";
  if (!rollout) return "not-rolled-out";
  return projectId && !member.authorized ? "not-set-up" : null;
}
