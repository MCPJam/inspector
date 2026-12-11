import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeLocalHarness, readLocalHarnessAuthorization, readLocalHarnessConsentState, revokeLocalHarnessAuthorization, updateAuthorizedWorkspace, acknowledgeLocalHarnessAutoApprove } from "../authorization.js";
import { LOCAL_HARNESS_POLICY_VERSION } from "../targets.js";
import { localHarnessStateRoot } from "../grants.js";
import { useDisposableHome } from "./disposable-home.js";
import {
  registerLocalHarnessSession,
  resetLocalHarnessRegistryForTests,
} from "../session-registry.js";

const onAuthorizationPrepared = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const chmod: typeof fs.chmod = async (path, mode) => {
    await fs.chmod(path, mode);
    if (typeof path === "string" && path.endsWith("authorizations.json.tmp")) {
      onAuthorizationPrepared();
    }
  };
  return { ...fs, chmod };
});

let root: string;
let restoreHome: () => void;
const binding = { userId: "user", machineId: "machine", projectId: "project", workspaceGrantId: "workspace" };
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "local-authorize-")); restoreHome = useDisposableHome(root); });
afterEach(async () => { onAuthorizationPrepared.mockReset(); vi.useRealTimers(); restoreHome(); await rm(root, { recursive: true, force: true }); });
afterEach(resetLocalHarnessRegistryForTests);
describe("durable local authorization", () => {
  it("distinguishes a revoked Codex authorization from first setup for the verified scope", async () => {
    const scope = [binding.userId, binding.machineId, binding.projectId, "codex"] as const;
    expect(await readLocalHarnessConsentState(...scope)).toMatchObject({ authorization: null, revoked: false });
    await authorizeLocalHarness({ ...binding, harnessId: "codex" });
    await revokeLocalHarnessAuthorization(binding.userId, binding.projectId);
    expect(await readLocalHarnessConsentState(...scope)).toMatchObject({ authorization: null, revoked: true });
    expect(await readLocalHarnessConsentState("other", binding.machineId, binding.projectId, "codex")).toMatchObject({ revoked: false });
    expect(await readLocalHarnessConsentState(binding.userId, binding.machineId, "other", "codex")).toMatchObject({ revoked: false });
    expect(await readLocalHarnessConsentState(binding.userId, binding.machineId, binding.projectId)).toMatchObject({ revoked: false });
    await authorizeLocalHarness({ ...binding, harnessId: "codex" });
    expect(await readLocalHarnessConsentState(...scope)).toMatchObject({ authorization: { harnessId: "codex" }, revoked: false });
  });
  it("survives execution credential expiry and is bound to member, project and machine", async () => {
    await authorizeLocalHarness(binding);
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toMatchObject({ workspaceGrantId: "workspace", unattended: true });
    expect(await readLocalHarnessAuthorization("other", "machine", "project")).toBeNull();
    expect(await readLocalHarnessAuthorization("user", "other", "project")).toBeNull();
    expect(await readLocalHarnessAuthorization("user", "machine", "other")).toBeNull();
  });
  it("serializes parallel setup and revokes only the selected project", async () => {
    await Promise.all([authorizeLocalHarness(binding), authorizeLocalHarness({ ...binding, projectId: "second" })]);
    await revokeLocalHarnessAuthorization("user", "project");
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toBeNull();
    expect(await readLocalHarnessAuthorization("user", "machine", "second")).not.toBeNull();
  });
  it("stops only the selected account and project's sessions in a shared folder", async () => {
    const bindings = [
      binding,
      { ...binding, userId: "other" },
      { ...binding, projectId: "second" },
    ];
    const stops = await Promise.all(
      bindings.map(async (sessionBinding, index) => {
        await authorizeLocalHarness(sessionBinding);
        const stop = vi.fn(async () => ({ stopped: true }));
        registerLocalHarnessSession({
          ...sessionBinding,
          sessionId: `session_${index}`,
          runtimeId: "runtime",
          brokerRunId: null,
          gateway: null,
          revokeLease: null,
          releaseRuntime: null,
          startedAt: Date.now(),
          stop,
        });
        return stop;
      }),
    );

    await revokeLocalHarnessAuthorization(binding.userId, binding.projectId);

    for (const [index, sessionBinding] of bindings.entries()) {
      expect(stops[index]).toHaveBeenCalledTimes(index === 0 ? 1 : 0);
      const authorization = await readLocalHarnessAuthorization(
        sessionBinding.userId,
        sessionBinding.machineId,
        sessionBinding.projectId,
      );
      expect(authorization?.workspaceGrantId).toBe(
        index === 0 ? undefined : binding.workspaceGrantId,
      );
    }
  });
  it("preserves the saved folder if replacement setup is cancelled before the atomic rename", async () => {
    await authorizeLocalHarness(binding);
    const controller = new AbortController();
    onAuthorizationPrepared.mockImplementationOnce(() => controller.abort());
    await expect(authorizeLocalHarness({ ...binding, workspaceGrantId: "replacement" }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toMatchObject({ workspaceGrantId: "workspace" });
    await expect(readFile(join(localHarnessStateRoot(), "authorizations.json.tmp"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("fails closed on a damaged store", async () => {
    await authorizeLocalHarness(binding);
    await writeFile(join(localHarnessStateRoot(), "authorizations.json"), "broken");
    await expect(readLocalHarnessAuthorization("user", "machine", "project")).rejects.toThrow("could not be read");
  });
});

describe("one authorization store shared by every Inspector version", () => {
  const storePath = () => join(localHarnessStateRoot(), "authorizations.json");
  /** How a build from before Codex reads the store: no harnessId at all. */
  async function legacyRead(userId: string, machineId: string, projectId: string) {
    const raw = JSON.parse(await readFile(storePath(), "utf8")) as {
      authorizations: Array<{ userId: string; machineId: string; projectId: string }>;
    };
    return raw.authorizations.find((a) => a.userId === userId && a.machineId === machineId && a.projectId === projectId) ?? null;
  }

  it("never lets an older build read a Codex authorization as Claude Code", async () => {
    await authorizeLocalHarness({ ...binding, harnessId: "codex" });
    expect(await legacyRead("user", "machine", "project")).toBeNull();
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).not.toBeNull();
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toBeNull();
  });

  it("keeps Claude Code records in the shape older builds read", async () => {
    await authorizeLocalHarness(binding);
    const legacy = await legacyRead("user", "machine", "project");
    expect(legacy).toMatchObject({ workspaceGrantId: "workspace", unattended: true });
    expect(legacy).not.toHaveProperty("harnessId");
  });

  it("reads a store written before Codex as Claude Code", async () => {
    await authorizeLocalHarness(binding); // creates the state directory
    await writeFile(storePath(), JSON.stringify({
      version: 1,
      authorizations: [{ ...binding, policyVersion: LOCAL_HARNESS_POLICY_VERSION, authorizedAt: new Date().toISOString(), unattended: true }],
    }));
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toMatchObject({ harnessId: "claude-code" });
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).toBeNull();
  });

  it("isolates writes per harness", async () => {
    await authorizeLocalHarness(binding);
    await authorizeLocalHarness({ ...binding, harnessId: "codex", workspaceGrantId: "codex-workspace" });
    await updateAuthorizedWorkspace({ ...binding, harnessId: "codex", workspaceGrantId: "moved" });
    expect(await readLocalHarnessAuthorization("user", "machine", "project")).toMatchObject({ workspaceGrantId: "workspace" });
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).toMatchObject({ workspaceGrantId: "moved" });
  });

  /** How a build that knows only Claude Code and Codex reads the store: it
   *  refuses the whole file over any other id in `harnessAuthorizations`. */
  async function twoHarnessRead() {
    const raw = JSON.parse(await readFile(storePath(), "utf8")) as {
      harnessAuthorizations?: Array<{ harnessId: string }>;
    };
    if ((raw.harnessAuthorizations ?? []).some((a) => a.harnessId !== "codex" && a.harnessId !== "claude-code")) {
      throw new Error("Local authorization could not be read");
    }
    return raw;
  }

  it("keeps every other runtime where builds that know two harnesses never read", async () => {
    await authorizeLocalHarness(binding);
    await authorizeLocalHarness({ ...binding, harnessId: "codex" });
    await authorizeLocalHarness({ ...binding, harnessId: "copilot-cli" });
    const raw = (await twoHarnessRead()) as { runtimeAuthorizations?: Array<{ harnessId: string }> };
    expect(raw.runtimeAuthorizations?.map((a) => a.harnessId)).toEqual(["copilot-cli"]);
    expect(await legacyRead("user", "machine", "project")).not.toHaveProperty("harnessId");
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "copilot-cli")).not.toBeNull();
  });

  it("keeps a newer build's runtime as written, and revokes it with its member", async () => {
    await authorizeLocalHarness(binding);
    const later = { ...binding, harnessId: "pi", policyVersion: LOCAL_HARNESS_POLICY_VERSION, authorizedAt: new Date().toISOString(), unattended: true, laterField: 1 };
    const raw = JSON.parse(await readFile(storePath(), "utf8"));
    await writeFile(storePath(), JSON.stringify({ ...raw, runtimeAuthorizations: [later] }));
    await authorizeLocalHarness({ ...binding, projectId: "second" }); // any write
    expect(JSON.parse(await readFile(storePath(), "utf8")).runtimeAuthorizations).toEqual([later]);
    await revokeLocalHarnessAuthorization("user", "project");
    expect(JSON.parse(await readFile(storePath(), "utf8")).runtimeAuthorizations).toEqual([]);
  });

  it("moves a Codex record an earlier build left in the legacy list", async () => {
    await authorizeLocalHarness(binding);
    await writeFile(storePath(), JSON.stringify({
      version: 1,
      authorizations: [{ ...binding, harnessId: "codex", policyVersion: LOCAL_HARNESS_POLICY_VERSION, authorizedAt: new Date().toISOString(), unattended: true }],
    }));
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).not.toBeNull();
    await authorizeLocalHarness({ ...binding, projectId: "second" }); // any write
    expect(await legacyRead("user", "machine", "project")).toBeNull();
    expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).not.toBeNull();
  });
});

it("auto approval consent is scoped, survives renewal, and is cleared by forgetting", async () => {
  await authorizeLocalHarness(binding);
  await acknowledgeLocalHarnessAutoApprove({ ...binding, harnessId: "claude-code" });
  expect((await readLocalHarnessAuthorization("user", "machine", "project"))?.autoApproveAcknowledgedAt).toBeTruthy();
  expect(await readLocalHarnessAuthorization("user", "machine", "project", "codex")).toBeNull();
  await authorizeLocalHarness(binding);
  expect((await readLocalHarnessAuthorization("user", "machine", "project"))?.autoApproveAcknowledgedAt).toBeTruthy();
  await revokeLocalHarnessAuthorization("user", "project");
  await authorizeLocalHarness(binding);
  expect((await readLocalHarnessAuthorization("user", "machine", "project"))?.autoApproveAcknowledgedAt).toBeUndefined();
});
it("cannot acknowledge absent authorization or an old policy", async () => {
  await expect(acknowledgeLocalHarnessAutoApprove({ ...binding, harnessId: "claude-code" })).rejects.toThrow("Set up");
  await authorizeLocalHarness(binding);
  const path = join(localHarnessStateRoot(), "authorizations.json");
  const state = JSON.parse(await (await import("node:fs/promises")).readFile(path, "utf8"));
  state.authorizations[0].policyVersion = "old";
  await writeFile(path, JSON.stringify(state));
  await expect(acknowledgeLocalHarnessAutoApprove({ ...binding, harnessId: "claude-code" })).rejects.toThrow("Set up");
});

it("keeps consent separate for harnesses sharing one project", async () => {
  await authorizeLocalHarness(binding);
  await authorizeLocalHarness({ ...binding, harnessId: "codex" });
  await acknowledgeLocalHarnessAutoApprove({ ...binding, harnessId: "codex" });
  expect((await readLocalHarnessAuthorization("user", "machine", "project"))?.autoApproveAcknowledgedAt).toBeUndefined();
  expect((await readLocalHarnessAuthorization("user", "machine", "project", "codex"))?.autoApproveAcknowledgedAt).toBeTruthy();
});
