import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(), actor: vi.fn(), authorization: vi.fn(), revoked: vi.fn(() => false), grant: vi.fn(), rollout: vi.fn(),
  status: vi.fn(), install: vi.fn(), startInstall: vi.fn(), register: vi.fn(), rolloutAnswer: vi.fn(),
  workspace: vi.fn(async () => ({ ok: true, grant: { workspaceGrantId: "set-up-workspace" } })),
  resolveWorkspace: vi.fn(),
  authorize: vi.fn(),
  background: vi.fn(async () => ({ kind: "started" })), policy: vi.fn(() => "auto"),
  refresh: vi.fn(async () => ({ state: "skipped", list: null })),
}));
vi.mock("../runtime-revocation.js", () => ({ refreshRevocations: mocks.refresh }));
vi.mock("convex/browser", () => ({ ConvexHttpClient: class { setAuth() {} query = mocks.query; } }));
const killSwitch = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../../../config.js", () => ({ HOSTED_MODE: false, get LOCAL_HARNESS_ENABLED() { return killSwitch.enabled; } }));
vi.mock("../acting-user.js", () => ({ resolveLocalHarnessActor: mocks.actor }));
vi.mock("../authorization.js", () => ({
  readLocalHarnessConsentState: async (...args: unknown[]) => ({
    authorization: await mocks.authorization(...args),
    revoked: mocks.revoked(),
  }),
  authorizeLocalHarness: mocks.authorize,
}));
vi.mock("../../../analytics.js", () => ({ evaluateLocalHarnessRollout: mocks.rollout, localHarnessRolloutAnswer: mocks.rolloutAnswer }));
const flagSource = vi.hoisted(() => ({ kind: "posthog" as "posthog" | "off" | "file" }));
vi.mock("../../../feature-flag-source.js", async (original) => ({
  ...await original<typeof import("../../../feature-flag-source.js")>(),
  resolveFeatureFlagSource: () => ({ kind: flagSource.kind, answers: {} }),
}));
vi.mock("../runtime-install.js", () => ({ expectedPackFor: () => ({ packVersion: "1", treeDigest: "sha256:verified" }), readRuntimeInstallStatus: mocks.status, installRuntimePack: mocks.install, startRuntimeInstall: mocks.startInstall, startBackgroundRuntimeUpdate: mocks.background, MANUAL_UPDATES_MESSAGE: "managed by your administrator", manifestWithExpectedBundleDigest: (value: unknown) => value }));
vi.mock("../runtime-update-policy.js", () => ({ readLocalRuntimeUpdatePolicy: async () => ({ policy: mocks.policy(), source: null }) }));
vi.mock("../runtime-identity.js", () => ({ resolveManagedBundle: async () => ({ ok: true, runtime: { runtimeId: "verified-runtime", adapterVersion: "1", digest: "sha256:verified" } }) }));
vi.mock("../availability.js", () => ({ localHarnessManifestsForDevelopment: (value: unknown) => value }));
type Verified = { ok: boolean; grantId?: string; reason?: string; message?: string };
const grantStore = vi.hoisted(() => ({
  verify: vi.fn(async (..._args: unknown[]): Promise<Verified> => ({ ok: true, grantId: "fresh-grant" })),
}));
vi.mock("../grants.js", () => ({
  getLocalMachineId: async () => "machine", grantLocalHarnessConsent: mocks.grant,
  localHarnessStateRoot: () => "/unused", registerWorkspaceGrant: mocks.workspace,
  resolveWorkspaceGrant: mocks.resolveWorkspace,
  hashGrantBinding: (binding: unknown) => JSON.stringify(binding),
  verifyLocalHarnessGrant: grantStore.verify,
}));
vi.mock("../instance-key.js", () => ({ readLocalInstanceIdentity: async () => ({ publicKey: "key", keyId: "registered" }), setRegisteredKeyId: vi.fn() }));
vi.mock("../../harness-model-broker.js", () => ({ registerLocalInstance: mocks.register }));
import { ensureLocalHarnessTarget, localHarnessAccountEnabled, localHarnessMemberRefusal, resetLocalHarnessRolloutForTests, setupLocalHarness } from "../readiness.js";
import { emitLocalRuntimeEvent, setRuntimeMetricsSinkForTests } from "../runtime-metrics.js";
import { takeTurnRuntimeStatus } from "../turn-runtime-status.js";
import { resetLaunchCredentialsForTests } from "../launch-credentials.js";
import { parkLocalTurn, resetApprovalParkForTests } from "../approval-park.js";
import { reportEndedKeptRuntime } from "../parked-runtime.js";
import { HarnessTurnRecord } from "../../harness-turn-event.js";
import { TurnTiming } from "../../../turn-timing.js";
import { setRegisteredKeyId } from "../instance-key.js";
import { localHarnessConsentTerms } from "../consent-terms.js";
const actor = { credential: "authkit" as const, subject: "user", userId: "authkit:user" };
beforeEach(() => {
  vi.clearAllMocks();
  killSwitch.enabled = true;
  resetLocalHarnessRolloutForTests();
  resetLaunchCredentialsForTests();
  vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
  mocks.actor.mockResolvedValue({ ok: true, actor });
  mocks.query.mockImplementation(async (name: string) => name === "projects:getMyProjects" ? [{ _id: "project" }] : { externalId: "user" });
  mocks.rollout.mockResolvedValue(true);
  mocks.authorization.mockResolvedValue({ workspaceGrantId: "saved-workspace" });
  mocks.resolveWorkspace.mockResolvedValue({ ok: true, canonicalPath: "/workspace" });
  mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "1" });
  mocks.register.mockResolvedValue({ ok: true, keyId: "registered" });
  mocks.grant.mockResolvedValue({ grantId: "fresh-grant", token: "fresh-token", expiresAt: "2099-01-01" });
});
describe("shared local readiness", () => {
  it("renews credentials from durable authorization without another setup action", async () => {
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(ready.target).toMatchObject({ workspaceGrantId: "saved-workspace", runtimeId: "verified-runtime", grantToken: "fresh-token", permissionProfile: "workspace-edits" });
    expect(mocks.authorization).toHaveBeenCalledWith("authkit:user", "machine", "project", "claude-code");
    expect(mocks.install).not.toHaveBeenCalled();
  });
  it("hands the turn the runtime selection it resolved the target from, once", async () => {
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.status).toHaveBeenCalledOnce();
    expect(takeTurnRuntimeStatus(ready.target)).toEqual({ state: "ready", runtimeRoot: "/runtime", packVersion: "1" });
    expect(takeTurnRuntimeStatus(ready.target)).toBeUndefined();
  });
  it("drops runtime events once the request's analytics answer is no", async () => {
    const sent = vi.fn();
    setRuntimeMetricsSinkForTests(sent);
    const emit = () => emitLocalRuntimeEvent("local_runtime_install_started", { harness_id: "claude-code" });
    try {
      await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", analyticsAllowed: true });
      emit();
      expect(sent).toHaveBeenCalledOnce();
      await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", analyticsAllowed: false });
      emit();
      expect(sent).toHaveBeenCalledOnce();
    } finally {
      setRuntimeMetricsSinkForTests(null);
    }
  });
  it("still refreshes the revocation list on every turn", async () => {
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
  });
  it("rechecks membership and refuses revoked authorization before minting a grant", async () => {
    mocks.query.mockResolvedValue([]);
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/membership/);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
  it("binds background execution to the captured member and session-owned workspace", async () => {
    const ready = await ensureLocalHarnessTarget({ bearer: "delegated", projectId: "project", scope: "unattended", workspaceGrantId: "scratch", trustedActor: actor });
    expect(mocks.actor).not.toHaveBeenCalled();
    expect(ready.target).toMatchObject({ workspaceGrantId: "scratch", permissionProfile: "unrestricted" });
    expect(mocks.grant).toHaveBeenCalledWith(expect.objectContaining({ scope: "unattended", userId: "authkit:user" }), expect.any(Object));
    mocks.query.mockImplementation(async (name: string) => name === "projects:getMyProjects" ? [{ _id: "project" }] : { externalId: "different-user" });
    await expect(ensureLocalHarnessTarget({ bearer: "delegated", projectId: "project", scope: "unattended", trustedActor: actor })).rejects.toThrow(/identity changed/);
  });
});

it("refuses a removed durable authorization before starting any runtime", async () => {
  mocks.authorization.mockResolvedValue(null);
  await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/Add client/);
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.grant).not.toHaveBeenCalled();
});
it("returns a typed refusal before starting the runtime when folder consent was revoked", async () => {
  mocks.authorization.mockResolvedValue(null);
  mocks.revoked.mockReturnValueOnce(true);
  await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", harnessId: "codex" })).rejects.toMatchObject({
    code: "local_folder_consent_revoked",
    message: "Local folder consent was revoked. Re-authorize the folder to continue.",
  });
  expect(mocks.status).not.toHaveBeenCalled();
  expect(mocks.grant).not.toHaveBeenCalled();
});
it("refuses rollout removal before issuing a grant", async () => {
  mocks.rollout.mockResolvedValue(false);
  await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/not available/);
  expect(mocks.grant).not.toHaveBeenCalled();
});

describe("a chat turn's registration and grant", () => {
  const turn = (overrides: Record<string, unknown> = {}) =>
    ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", reuseCredentials: true, ...overrides });

  it("are reused by the member's next turn on the same machine and workspace", async () => {
    const first = await turn();
    const second = await turn();
    expect(mocks.register).toHaveBeenCalledOnce();
    expect(mocks.grant).toHaveBeenCalledOnce();
    expect(second.target.grantToken).toBe(first.target.grantToken);
    // Each turn still gets its own target, and every other check runs again.
    expect(second.target).not.toBe(first.target);
    expect(setRegisteredKeyId).toHaveBeenLastCalledWith("registered");
    expect(mocks.authorization).toHaveBeenCalledTimes(2);
    expect(mocks.status).toHaveBeenCalledTimes(2);
  });

  it("are minted afresh for another workspace, and for a caller that does not reuse them", async () => {
    await turn();
    mocks.authorization.mockResolvedValue({ workspaceGrantId: "other-workspace" });
    await turn();
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.register).toHaveBeenCalledTimes(3);
    expect(mocks.grant).toHaveBeenCalledTimes(3);
  });

  it("never extend a grant: one about to expire is replaced", async () => {
    mocks.grant.mockResolvedValueOnce({ grantId: "short", token: "short-token", expiresAt: new Date(Date.now() + 4 * 60_000).toISOString() });
    await turn();
    const next = await turn();
    expect(mocks.grant).toHaveBeenCalledTimes(2);
    expect(next.target.grantToken).toBe("fresh-token");
  });

  it("replace a grant that no longer verifies rather than hand it to a turn", async () => {
    await turn();
    grantStore.verify.mockResolvedValueOnce({ ok: false, reason: "absent", message: "no local harness grant matches the presented capability" });
    mocks.grant.mockResolvedValueOnce({ grantId: "renewed", token: "renewed-token", expiresAt: "2099-01-01" });
    const next = await turn();
    expect(grantStore.verify).toHaveBeenCalledWith("fresh-token", expect.objectContaining({ workspaceGrantId: "saved-workspace", runtimeId: "verified-runtime" }), expect.any(Object));
    expect(next.target.grantToken).toBe("renewed-token");
    expect(mocks.register).toHaveBeenCalledTimes(2);
  });

  it("do not outlive a revoked authorization: the next turn is refused", async () => {
    await turn();
    mocks.authorization.mockResolvedValue(null);
    await expect(turn()).rejects.toThrow(/Add client/);
    expect(grantStore.verify).not.toHaveBeenCalled();
    expect(mocks.grant).toHaveBeenCalledOnce();
  });
});

describe("runtimes kept on a pack this build no longer selects", () => {
  const keptOn = (sessionId: string, runtimeDigest: string, harnessId = "claude-code") => {
    const end = vi.fn(async (_reason: string) => {});
    parkLocalTurn({
      sessionId, generation: "gen-1", userId: "authkit:user", projectId: "project", harnessId,
      runtimeDigest, stateVersion: 1, fingerprint: "config", resources: {}, end,
      isAlive: () => true, holdModelTraffic: () => {},
    });
    return end;
  };
  afterEach(() => resetApprovalParkForTests());

  it("end when readiness selects another pack for their harness", async () => {
    const onOld = keptOn("old", "sha256:old");
    const onCurrent = keptOn("current", "sha256:current");
    const otherHarness = keptOn("codex", "sha256:old", "codex");
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "2", digest: "sha256:current" });
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    await vi.waitFor(() => expect(onOld).toHaveBeenCalledWith("runtime-update"));
    expect(onCurrent).not.toHaveBeenCalled();
    expect(otherHarness).not.toHaveBeenCalled();
  });

  it("tell the next turn's event that an update ended the runtime its lane names", async () => {
    keptOn("old", "sha256:old");
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "2", digest: "sha256:current" });
    // Readiness runs before the turn's own preparation, and ends the kept runtime there.
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    const sink = { surface: "web" as const, capture: vi.fn() };
    const record = new HarnessTurnRecord(new TurnTiming({ harnessTurnEvent: sink }), "codex", true);
    reportEndedKeptRuntime({
      sessionId: "old",
      keptRuntime: { fingerprint: "config", committed: { generation: "gen-1", stateVersion: 1 } },
      onKeptRuntime: record.keptRuntime,
    });
    record.sessionStarted({ approval: false, resumed: true, resetReason: undefined });
    record.close({ aborted: false, completed: true, bootstrap: undefined });
    expect(sink.capture.mock.calls[0]![0]).toMatchObject({
      surface: "local", start: "disk_resume", fallback_reason: "runtime_update",
    });
  });

  it("end when readiness finds their pack revoked", async () => {
    const kept = keptOn("kept", "sha256:old");
    mocks.status.mockResolvedValue({ state: "revoked", packVersion: "1", message: "MCPJam withdrew the claude-code runtime 1" });
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/withdrew/);
    await vi.waitFor(() => expect(kept).toHaveBeenCalledWith("runtime-update"));
  });
});

describe("the rollout answer", () => {
  it("is asked at most once a minute per member while it says yes", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
      await localHarnessAccountEnabled("session", "project");
      await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
      expect(mocks.rollout).toHaveBeenCalledOnce();
      // Another member, or another harness's cohort, is its own answer.
      mocks.actor.mockResolvedValueOnce({ ok: true, actor: { ...actor, subject: "other", userId: "authkit:other" } });
      await localHarnessAccountEnabled("session", "project");
      await localHarnessAccountEnabled("session", "project", "codex");
      expect(mocks.rollout).toHaveBeenCalledTimes(3);
      now.mockReturnValue(1_000_000 + 60_000);
      await localHarnessAccountEnabled("session", "project");
      expect(mocks.rollout).toHaveBeenCalledTimes(4);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps no answer but yes, so a refusal or a failed request is asked again", async () => {
    mocks.rollout.mockResolvedValueOnce(false);
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/not available/);
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.rollout).toHaveBeenCalledTimes(2);
  });

  it("does not outlive the kill switch, which is read on every turn", async () => {
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    killSwitch.enabled = false;
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/unavailable on this server/);
    await expect(localHarnessAccountEnabled("session", "project")).resolves.toBe(false);
    expect(mocks.grant).toHaveBeenCalledOnce();
  });
});

it("preserves local intent on rollout or verification failure after authorization", async () => {
  mocks.rollout.mockResolvedValue(false);
  await expect(localHarnessAccountEnabled("session", "project")).rejects.toThrow(/could not be verified/);
  mocks.query.mockRejectedValue(new Error("backend offline"));
  await expect(localHarnessAccountEnabled("session", "project")).rejects.toThrow("backend offline");
  mocks.authorization.mockResolvedValue(null);
  await expect(localHarnessAccountEnabled("session", "new-project")).resolves.toBe(false);
});

describe("each local harness has its own authorization, rollout and runtime (D3, D5)", () => {
  it("reads Codex's authorization and Codex's rollout flag, never Claude Code's", async () => {
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", harnessId: "codex" });
    expect(mocks.authorization).toHaveBeenCalledWith("authkit:user", "machine", "project", "codex");
    expect(mocks.rollout).toHaveBeenCalledWith("user", undefined, "local-codex-enabled");
    expect(mocks.status).toHaveBeenCalledWith({ harnessId: "codex" });
    expect(mocks.grant).toHaveBeenCalledWith(expect.objectContaining({ harnessId: "codex" }), expect.any(Object));
    expect(ready.target).toMatchObject({ permissionProfile: "workspace-edits" });
  });

  it("names the harness the user set up when Codex is not authorized", async () => {
    mocks.authorization.mockResolvedValue(null);
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", harnessId: "codex" })).rejects.toThrow(/Set up Codex from Add client/);
  });

  it("checks the Codex rollout cohort for account eligibility", async () => {
    await localHarnessAccountEnabled("session", "project", "codex");
    expect(mocks.rollout).toHaveBeenCalledWith("user", undefined, "local-codex-enabled");
  });
});

it("refuses attended Off before installation, registration or grant creation", async () => {
  await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended", requireToolApproval: false })).rejects.toMatchObject({ status: "auto-approve-consent-required" });
  expect(mocks.status).not.toHaveBeenCalled();
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.register).not.toHaveBeenCalled();
  expect(mocks.grant).not.toHaveBeenCalled();
});
it("keeps unattended Off independent of attended acknowledgement", async () => {
  const result = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "unattended", requireToolApproval: false });
  expect(result.target.permissionProfile).toBe("unrestricted");
});

describe("a turn never waits on a download it does not need", () => {
  it("runs on the permitted previous pack while the desired one installs in the background", async () => {
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime/1.0.0", packVersion: "1.0.0", digest: "sha256:old", role: "permitted", update: { state: "absent", packVersion: "1.0.1" } });
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(ready.runtime.packVersion).toBe("1.0.0");
    expect(mocks.background).toHaveBeenCalledWith("claude-code");
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it("starts nothing when the desired pack is the one selected", async () => {
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "1", role: "desired" });
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.background).not.toHaveBeenCalled();
  });

  it("waits only on a first-time install", async () => {
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    mocks.install.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "1", digest: "sha256:new" });
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(mocks.install).toHaveBeenCalledWith({ harnessId: "claude-code", trigger: "readiness" });
    expect(ready.runtime.packVersion).toBe("1");
  });

  it("installs for an explicit setup as the user's gesture, which never backs off", async () => {
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    const expectedPack = { packVersion: "1", treeDigest: "sha256:verified" };
    mocks.install.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: expectedPack.packVersion, digest: expectedPack.treeDigest });
    await setupLocalHarness({
      bearer: "session", projectId: "project", workspaceGrantId: "chosen-workspace",
      expect: localHarnessConsentTerms("machine", expectedPack),
    });
    expect(mocks.install).toHaveBeenCalledWith({ harnessId: "claude-code", trigger: "gesture", expectedPack });
  });

  it("refuses a changed pack before authorizing a folder or starting an install", async () => {
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    await expect(setupLocalHarness({
      bearer: "session", projectId: "project", workspaceGrantId: "chosen-workspace",
      expect: localHarnessConsentTerms("machine", { packVersion: "1", treeDigest: "sha256:old" }),
    })).rejects.toMatchObject({ changed: ["treeDigest"] });
    expect(mocks.resolveWorkspace).not.toHaveBeenCalled();
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
  });

  it("leaves no durable authorization to renew when the installed pack differs", async () => {
    mocks.authorization.mockResolvedValue(null);
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    mocks.install.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "2", digest: "sha256:new" });
    await expect(setupLocalHarness({
      bearer: "session", projectId: "project", workspaceGrantId: "chosen-workspace",
      expect: localHarnessConsentTerms("machine", { packVersion: "1", treeDigest: "sha256:verified" }),
    })).rejects.toMatchObject({ changed: ["packVersion", "treeDigest"] });
    expect(mocks.authorize).not.toHaveBeenCalled();
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/Add client/);
    expect(mocks.grant).not.toHaveBeenCalled();
  });

  it("waits for runtime readiness before completing the explicit folder authorization", async () => {
    mocks.authorization.mockResolvedValue(null);
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    mocks.startInstall.mockResolvedValue({ kind: "started" });
    const approved = localHarnessConsentTerms("machine", { packVersion: "1", treeDigest: "sha256:verified" });
    const args = {
      bearer: "session", projectId: "project", workspaceGrantId: "chosen-workspace",
      waitForInstall: false, expect: approved,
    };
    await expect(setupLocalHarness(args)).rejects.toThrow(/Installing/);
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "1", digest: "sha256:verified" });
    const ready = await setupLocalHarness(args);
    expect(ready.target.workspaceGrantId).toBe("chosen-workspace");
    expect(mocks.authorize).toHaveBeenCalledExactlyOnceWith({
      userId: "authkit:user", machineId: "machine", projectId: "project",
      workspaceGrantId: "chosen-workspace", harnessId: "claude-code",
    }, undefined);
  });

  it("repairs a missing pack using the custom folder in the existing authorization", async () => {
    mocks.authorization.mockResolvedValue({ workspaceGrantId: "custom-folder" });
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    mocks.install.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime", packVersion: "1", digest: "sha256:new" });
    const ready = await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    expect(ready.target.workspaceGrantId).toBe("custom-folder");
    expect(mocks.resolveWorkspace).toHaveBeenCalledWith("custom-folder");
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.workspace).not.toHaveBeenCalled();
  });

  it("uses the folder authorized by this setup even if a concurrent setup saved another", async () => {
    mocks.authorization.mockResolvedValue({ workspaceGrantId: "concurrent-workspace" });
    const ready = await setupLocalHarness({ bearer: "session", projectId: "project", workspaceGrantId: "chosen-workspace" });
    expect(mocks.resolveWorkspace).toHaveBeenCalledWith("chosen-workspace");
    expect(mocks.authorize).toHaveBeenCalledWith({
      userId: "authkit:user", machineId: "machine", projectId: "project",
      workspaceGrantId: "chosen-workspace", harnessId: "claude-code",
    });
    expect(mocks.workspace).not.toHaveBeenCalled();
    expect(ready.target.workspaceGrantId).toBe("chosen-workspace");
  });

  it("refuses an unavailable folder before granting setup", async () => {
    mocks.resolveWorkspace.mockResolvedValueOnce({ ok: false, message: "The folder is no longer available." });
    await expect(setupLocalHarness({ bearer: "session", projectId: "project", workspaceGrantId: "stale" }))
      .rejects.toThrow("The folder is no longer available.");
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it("installs nothing under an administrator's manual update policy", async () => {
    mocks.status.mockResolvedValue({ state: "absent", packVersion: "1" });
    mocks.policy.mockReturnValue("manual");
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/administrator/);
    expect(mocks.install).not.toHaveBeenCalled();
    mocks.policy.mockReturnValue("auto");
  });

  it("fails closed with MCPJam's message when the only installable pack was withdrawn", async () => {
    mocks.status.mockResolvedValue({ state: "revoked", packVersion: "1", message: "MCPJam withdrew the claude-code runtime 1" });
    await expect(ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" })).rejects.toThrow(/withdrew/);
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
  });
});

describe("an update never widens permissions (invariant 3)", () => {
  it("re-mints the grant for the new runtime at the SAME profile and policy, under the existing authorization", async () => {
    const { authorizeLocalHarness } = await import("../authorization.js");
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime/1.0.0", packVersion: "1.0.0", digest: "sha256:old", role: "desired" });
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    const before = mocks.grant.mock.calls.at(-1)![0];
    mocks.status.mockResolvedValue({ state: "ready", runtimeRoot: "/runtime/1.0.1", packVersion: "1.0.1", digest: "sha256:new", role: "desired" });
    await ensureLocalHarnessTarget({ bearer: "session", projectId: "project", scope: "attended" });
    const after = mocks.grant.mock.calls.at(-1)![0];
    expect(after.permissionProfile).toBe(before.permissionProfile);
    expect(after.policyVersion).toBe(before.policyVersion);
    expect(after.scope).toBe(before.scope);
    expect(after.workspaceGrantId).toBe(before.workspaceGrantId);
    // No new consent was recorded: the durable authorization carries over.
    expect(authorizeLocalHarness).not.toHaveBeenCalled();
  });
});

describe("why the account check refused, for a refusal's text", () => {
  beforeEach(() => {
    flagSource.kind = "posthog";
    mocks.rolloutAnswer.mockResolvedValue(true);
  });

  it("sends only a member in the rollout without this project's authorization to set it up", async () => {
    mocks.authorization.mockResolvedValue(null);
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("not-set-up");
    expect(mocks.authorization).toHaveBeenCalledWith("authkit:user", "machine", "project", "claude-code");
    // Asked of the harness's own cohort, with the backend-verified email.
    mocks.query.mockResolvedValue({ email: "member@example.com" });
    await localHarnessMemberRefusal("session", "project", "codex");
    expect(mocks.rolloutAnswer).toHaveBeenLastCalledWith("user", "member@example.com", "local-codex-enabled");
  });

  it("says the account is outside the rollout rather than sending it to a setup it can't see", async () => {
    mocks.authorization.mockResolvedValue(null);
    mocks.rolloutAnswer.mockResolvedValue(false);
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("not-rolled-out");
  });

  it("never reads a failed rollout request, or a switched-off flag source, as outside the rollout", async () => {
    mocks.rolloutAnswer.mockResolvedValue(undefined);
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("rollout-unknown");
    mocks.query.mockRejectedValue(new Error("backend offline"));
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("rollout-unknown");
    flagSource.kind = "off";
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("flags-off");
    // Only the first case reached PostHog: the second failed reading the
    // member's email, and the third never asks a switched-off source.
    expect(mocks.rolloutAnswer).toHaveBeenCalledTimes(1);
  });

  it("names no fix a sign-in can't provide: no bearer, or no member identity here", async () => {
    await expect(localHarnessMemberRefusal(undefined, "project", "claude-code")).resolves.toBe("actor-refused");
    mocks.actor.mockResolvedValue({ ok: false, reason: "api-key", status: 403, message: "refused" });
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBe("actor-refused");
    expect(mocks.rolloutAnswer).not.toHaveBeenCalled();
  });

  it("finds nothing to refuse for an authorized member in the rollout", async () => {
    await expect(localHarnessMemberRefusal("session", "project", "claude-code")).resolves.toBeNull();
  });
});
