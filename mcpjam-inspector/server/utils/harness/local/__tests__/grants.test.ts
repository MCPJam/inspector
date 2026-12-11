import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  LOCAL_HARNESS_POLICY_VERSION,
  type LocalPermissionProfile,
} from "../targets.js";
import {
  getLocalMachineId,
  GrantStateUnreadableError,
  isFilesystemRoot,
  grantLocalHarnessConsent,
  hashGrantBinding,
  pruneExpiredHarnessGrants,
  registerWorkspaceGrant,
  resolveWorkspaceGrant,
  revokeLocalHarnessGrants,
  verifyLocalHarnessGrant,
  type HarnessGrantBinding,
} from "../grants.js";
import { useDisposableHome } from "./disposable-home.js";

let base: string;
let workspace: string;
let restoreHome: () => void;

function binding(
  overrides: Partial<HarnessGrantBinding> = {},
): HarnessGrantBinding {
  return {
    userId: "user_1",
    machineId: "mach_1",
    projectId: "proj_1",
    workspaceGrantId: "ws_1",
    harnessId: "claude-code",
    targetKind: "local-native",
    runtimeId: "rt_1",
    permissionProfile: "workspace-edits",
    policyVersion: LOCAL_HARNESS_POLICY_VERSION,
    ...overrides,
  };
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "mcpjam-grants-")));
  restoreHome = useDisposableHome(base);
  workspace = join(base, "project");
  await mkdir(workspace, { recursive: true });
});

afterAll(() => {
  restoreHome();
});

beforeEach(async () => {
  const dir = join(base, ".mcpjam", "harness-local");
  await rm(join(dir, "grants.json"), { force: true });
  await rm(join(dir, "grants.json.tmp"), { force: true });
  await rm(join(dir, "grants.lock"), { force: true });
});

describe("workspace grants", () => {
  it("returns an opaque id, never the path, and canonicalizes the selection", async () => {
    const linked = join(base, "project-link");
    // A junction on Windows, which needs no privilege; POSIX ignores the type.
    await symlink(workspace, linked, "junction");
    const result = await registerWorkspaceGrant(linked);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.grant.workspaceGrantId).toMatch(/^ws_/);
    expect(result.grant.workspaceGrantId).not.toContain(workspace);
    // The link and the target register as the SAME grant, because the
    // canonical path is what authorization is about.
    expect(result.grant.canonicalPath).toBe(workspace);
    const direct = await registerWorkspaceGrant(workspace);
    expect(direct.ok && direct.grant.workspaceGrantId).toBe(
      result.grant.workspaceGrantId,
    );
  });

  it("resolves an id back to its canonical path only inside this process", async () => {
    const result = await registerWorkspaceGrant(workspace);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await expect(
      resolveWorkspaceGrant(result.grant.workspaceGrantId),
    ).resolves.toEqual({ ok: true, canonicalPath: workspace });
  });

  it("refuses MCPJam trust directories but allows managed run workspaces", async () => {
    const trust = join(base, ".mcpjam", "harness-local");
    const managed = join(base, ".mcpjam", "harness-workspaces", "run-1");
    await mkdir(trust, { recursive: true });
    await mkdir(managed, { recursive: true });
    expect((await registerWorkspaceGrant(trust)).ok).toBe(false);
    expect((await registerWorkspaceGrant(managed)).ok).toBe(true);
  });

  it("revalidates persisted paths if a grant is tampered to point at HOME", async () => {
    const registered = await registerWorkspaceGrant(workspace);
    if (!registered.ok) throw new Error("fixture registration failed");
    const path = join(base, ".mcpjam", "harness-local", "grants.json");
    const state = JSON.parse(await readFile(path, "utf8"));
    state.workspaces[0].canonicalPath = base;
    await writeFile(path, JSON.stringify(state));
    expect((await resolveWorkspaceGrant(registered.grant.workspaceGrantId)).ok).toBe(false);
  });

  it("refuses an unknown id", async () => {
    await expect(resolveWorkspaceGrant("ws_nope")).resolves.toMatchObject({
      ok: false,
    });
  });

  // Driven through the predicate rather than `registerWorkspaceGrant`: on a
  // Linux runner `realpath("C:\\")` fails long before the root check runs, so
  // the one platform-specific rule this covers would never be exercised.
  it("treats a Windows drive root as a filesystem root", () => {
    for (const root of ["C:\\", "C:/", "D:\\", "z:", "C:"]) {
      expect(isFilesystemRoot(root)).toBe(true);
    }
    expect(isFilesystemRoot("/")).toBe(true);
    // A UNC SHARE root is a root too. An earlier version of this test asserted
    // the opposite, which is how the gap got written down as intended.
    for (const share of [
      "\\\\server\\share",
      "\\\\server\\share\\",
      "\\\\server\\share/",
      "\\\\server",
    ]) {
      expect(isFilesystemRoot(share)).toBe(true);
    }
    // A directory ON a volume, or BELOW a share, is neither.
    for (const notRoot of [
      "C:\\code",
      "C:/code",
      "C:\\code\\project",
      "/home/user/code",
      "\\\\server\\share\\project",
    ]) {
      expect(isFilesystemRoot(notRoot)).toBe(false);
    }
  });

  it("does not read a doubled leading slash as a share root", () => {
    // POSIX lets an implementation keep exactly two leading slashes, and
    // `//server/share` is only a share on Windows — where the canonical form
    // this predicate is handed always uses backslashes, because that is what
    // `realpath` and `path.resolve` answer there. Matching `//` as well meant
    // an ordinary POSIX directory was refused as a whole network share, so
    // `//tmp/project` could not be a workspace at all.
    for (const posix of [
      "//tmp/project",
      "//home/user",
      "//tmp/project/",
      "//server/share/project",
    ]) {
      expect(isFilesystemRoot(posix)).toBe(false);
    }
    // The two-slash forms that ARE roots stay roots, by the rule above them:
    // one slash is the POSIX root, and everything under `//` is an ordinary
    // path with a doubled separator.
    expect(isFilesystemRoot("/")).toBe(true);
  });

  it("refuses a file, a missing path, the home directory, and the root", async () => {
    const { writeFile } = await import("node:fs/promises");
    const file = join(base, "not-a-dir.txt");
    await writeFile(file, "x");
    await expect(registerWorkspaceGrant(file)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/not a directory/),
    });
    await expect(
      registerWorkspaceGrant(join(base, "nope")),
    ).resolves.toMatchObject({
      ok: false,
    });
    await expect(registerWorkspaceGrant(base)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/project directory/),
    });
    await expect(registerWorkspaceGrant("/")).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/project directory/),
    });
  });

  it("fails closed on malformed persisted state and never overwrites it", async () => {
    // Local state can be hand-edited or truncated. Verification returns a
    // refusal, while mutations reject rather than treating the file as empty
    // and replacing the only record of outstanding capabilities.
    const { mkdir, writeFile } = await import("node:fs/promises");
    const dir = join(base, ".mcpjam", "harness-local");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(dir, "grants.json"),
      JSON.stringify({
        version: 1,
        workspaces: [{ nonsense: true }],
        harnessGrants: [
          { grantId: "g1", tokenHash: 42, bindingHash: "x", expiresAt: "soon" },
          {
            grantId: "g2",
            tokenHash: "zz",
            bindingHash: "x",
            expiresAt: "nope",
          },
          null,
        ],
      }),
    );
    await expect(
      verifyLocalHarnessGrant("x".repeat(64), binding()),
    ).resolves.toMatchObject({ ok: false, reason: "invalid" });
    await expect(resolveWorkspaceGrant("ws_1")).resolves.toMatchObject({
      ok: false,
    });
    await expect(pruneExpiredHarnessGrants()).rejects.toThrow(
      GrantStateUnreadableError,
    );
    expect(await readFile(join(dir, "grants.json"), "utf8")).toContain(
      '"nonsense":true',
    );
  });
});

describe("one grant store shared by every Inspector version", () => {
  const storePath = () => join(base, ".mcpjam", "harness-local", "grants.json");
  /** How a build that knows only Claude Code and Codex validates the store. */
  const twoHarnessValid = (raw: { harnessGrants: Array<{ binding: { harnessId: string } }> }) =>
    raw.harnessGrants.every((grant) => grant.binding.harnessId === "claude-code" || grant.binding.harnessId === "codex");

  it("writes every other runtime's grant where those builds never read", async () => {
    await grantLocalHarnessConsent(binding());
    const copilot = await grantLocalHarnessConsent(binding({ harnessId: "copilot-cli" }));
    const raw = JSON.parse(await readFile(storePath(), "utf8"));
    expect(twoHarnessValid(raw)).toBe(true);
    expect(raw.runtimeGrants.map((grant: { binding: { harnessId: string } }) => grant.binding.harnessId)).toEqual(["copilot-cli"]);
    expect((await verifyLocalHarnessGrant(copilot.token, binding({ harnessId: "copilot-cli" }))).ok).toBe(true);
  });

  it("keeps a newer build's grant as written, and drops it on revoke and expiry", async () => {
    await grantLocalHarnessConsent(binding());
    const later = {
      grantId: "later", tokenHash: "0".repeat(64), bindingHash: "1".repeat(64),
      binding: { ...binding(), harnessId: "pi" },
      grantedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const raw = JSON.parse(await readFile(storePath(), "utf8"));
    await writeFile(storePath(), JSON.stringify({ ...raw, runtimeGrants: [later] }));
    await grantLocalHarnessConsent(binding({ projectId: "proj_2" })); // any write
    expect(JSON.parse(await readFile(storePath(), "utf8")).runtimeGrants).toEqual([later]);
    await pruneExpiredHarnessGrants(Date.now() + 120_000);
    expect(JSON.parse(await readFile(storePath(), "utf8")).runtimeGrants).toEqual([]);
    await writeFile(storePath(), JSON.stringify({ ...JSON.parse(await readFile(storePath(), "utf8")), runtimeGrants: [later] }));
    expect(await revokeLocalHarnessGrants({ userId: "user_1" })).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(storePath(), "utf8")).runtimeGrants).toEqual([]);
  });
});

describe("the cross-process grant lock", () => {
  it("waits for another live Inspector instead of losing its update", async () => {
    const dir = join(base, ".mcpjam", "harness-local");
    const lock = join(dir, "grants.lock");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(
      lock,
      JSON.stringify({
        pid: process.pid,
        nonce: "another-inspector",
        at: Date.now(),
      }),
    );

    let settled = false;
    const pending = grantLocalHarnessConsent(binding()).then(() => {
      settled = true;
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
    expect(settled).toBe(false);
    expect(JSON.parse(await readFile(lock, "utf8")).nonce).toBe(
      "another-inspector",
    );

    await rm(lock, { force: true });
    await pending;
    expect(settled).toBe(true);
  });
});

describe("harness consent", () => {
  it("verifies a capability against the exact terms it was minted for", async () => {
    const { token } = await grantLocalHarnessConsent(binding());
    await expect(
      verifyLocalHarnessGrant(token, binding()),
    ).resolves.toMatchObject({
      ok: true,
    });
  });

  it("stores only a hash — the plaintext is returned once and never persisted", async () => {
    const { token } = await grantLocalHarnessConsent(binding());
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(
      join(base, ".mcpjam", "harness-local", "grants.json"),
      "utf8",
    );
    expect(raw).not.toContain(token);
  });

  it("rejects an absent or malformed capability", async () => {
    await expect(
      verifyLocalHarnessGrant(undefined, binding()),
    ).resolves.toMatchObject({
      reason: "invalid",
    });
    await expect(
      verifyLocalHarnessGrant("short", binding()),
    ).resolves.toMatchObject({
      reason: "invalid",
    });
    await expect(
      verifyLocalHarnessGrant("x".repeat(64), binding()),
    ).resolves.toMatchObject({ reason: "absent" });
  });

  const drifts: Array<[string, Partial<HarnessGrantBinding>]> = [
    ["a different user", { userId: "user_2" }],
    ["a different machine", { machineId: "mach_2" }],
    ["a different project", { projectId: "proj_2" }],
    ["a different workspace", { workspaceGrantId: "ws_2" }],
    ["a different harness", { harnessId: "codex" }],
    ["a different target mode", { targetKind: "local-isolated" }],
    ["a different isolation backend", { backend: "linux-bwrap" }],
    ["a replaced runtime", { runtimeId: "rt_2" }],
    [
      "a widened permission profile",
      { permissionProfile: "unrestricted" as LocalPermissionProfile },
    ],
  ];

  it.each(drifts)(
    "refuses the same capability under %s",
    async (_label, drift) => {
      const { token } = await grantLocalHarnessConsent(binding());
      await expect(
        verifyLocalHarnessGrant(token, binding(drift)),
      ).resolves.toMatchObject({ reason: "binding-mismatch" });
    },
  );

  it("refuses a grant minted under a superseded policy version", async () => {
    const stale = binding({ policyVersion: "local-harness-policy-1999-01-01" });
    const { token } = await grantLocalHarnessConsent(stale);
    const result = await verifyLocalHarnessGrant(token, stale);
    expect(result).toMatchObject({ reason: "binding-mismatch" });
    expect((result as { message: string }).message).toMatch(/terms changed/);
  });

  it("expires", async () => {
    const now = Date.now();
    const { token } = await grantLocalHarnessConsent(binding(), {
      ttlMs: 1_000,
      now,
    });
    await expect(
      verifyLocalHarnessGrant(token, binding(), { now: now + 2_000 }),
    ).resolves.toMatchObject({ reason: "expired" });
  });

  it("keeps concurrent turns valid when credentials are renewed", async () => {
    const first = await grantLocalHarnessConsent(binding());
    const second = await grantLocalHarnessConsent(binding());
    await expect(
      verifyLocalHarnessGrant(first.token, binding()),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      verifyLocalHarnessGrant(second.token, binding()),
    ).resolves.toMatchObject({ ok: true });
  });

  it("revokes by grant id, by binding, and wholesale", async () => {
    const a = await grantLocalHarnessConsent(binding());
    expect(await revokeLocalHarnessGrants({ grantId: a.grantId })).toBe(1);
    await expect(
      verifyLocalHarnessGrant(a.token, binding()),
    ).resolves.toMatchObject({
      ok: false,
    });

    const b = await grantLocalHarnessConsent(binding());
    expect(await revokeLocalHarnessGrants({ binding: binding() })).toBe(1);
    await expect(
      verifyLocalHarnessGrant(b.token, binding()),
    ).resolves.toMatchObject({
      ok: false,
    });

    await grantLocalHarnessConsent(binding());
    await grantLocalHarnessConsent(binding({ projectId: "proj_2" }));
    expect(await revokeLocalHarnessGrants()).toBe(2);
  });

  it("restricts single-grant revocation to the matching user and grant", async () => {
    const ownBinding = binding();
    const otherBinding = binding({ userId: "user_2" });
    const [first, second, other] = await Promise.all([
      grantLocalHarnessConsent(ownBinding),
      grantLocalHarnessConsent(ownBinding),
      grantLocalHarnessConsent(otherBinding),
    ]);

    await expect(
      revokeLocalHarnessGrants({
        userId: ownBinding.userId,
        grantId: other.grantId,
      }),
    ).resolves.toBe(0);
    await expect(
      revokeLocalHarnessGrants({
        userId: ownBinding.userId,
        grantId: first.grantId,
      }),
    ).resolves.toBe(1);
    await expect(verifyLocalHarnessGrant(first.token, ownBinding)).resolves.toMatchObject({
      ok: false,
    });
    await expect(verifyLocalHarnessGrant(second.token, ownBinding)).resolves.toMatchObject({
      ok: true,
    });
    await expect(verifyLocalHarnessGrant(other.token, otherBinding)).resolves.toMatchObject({
      ok: true,
    });
  });

  it("prunes expired grants", async () => {
    const now = Date.now();
    await grantLocalHarnessConsent(binding(), { ttlMs: 1_000, now });
    expect(await pruneExpiredHarnessGrants(now + 2_000)).toBe(1);
  });

  it("hashes bindings by value, not by object identity or key order", () => {
    const a: HarnessGrantBinding = binding();
    const b: HarnessGrantBinding = {
      policyVersion: a.policyVersion,
      permissionProfile: a.permissionProfile,
      runtimeId: a.runtimeId,
      targetKind: a.targetKind,
      harnessId: a.harnessId,
      workspaceGrantId: a.workspaceGrantId,
      projectId: a.projectId,
      machineId: a.machineId,
      userId: a.userId,
    };
    expect(hashGrantBinding(a)).toBe(hashGrantBinding(b));
  });

  it("does not fold an isolation policy version into a NATIVE hash", () => {
    // A native binding has no isolation policy to be bound to, so hashing a
    // constant `null` for it would change every native hash whenever the field
    // was introduced — invalidating consents the local policy never touched.
    // A native binding that carries one anyway is refused by verification, not
    // admitted by the hash.
    const native = binding();
    expect(native.targetKind).toBe("local-native");
    expect(
      hashGrantBinding({
        ...native,
        isolationPolicyVersion: "whatever",
      } as HarnessGrantBinding),
    ).toBe(hashGrantBinding(native));
  });

  it("binds an ISOLATED hash to the isolation policy version", () => {
    const isolated: HarnessGrantBinding = {
      ...binding(),
      targetKind: "local-isolated",
      isolationPolicyVersion: "iso-1",
    };
    expect(
      hashGrantBinding({ ...isolated, isolationPolicyVersion: "iso-2" }),
    ).not.toBe(hashGrantBinding(isolated));
  });
});

describe("machine identity", () => {
  it("is stable across calls and is not derived from hardware", async () => {
    const first = await getLocalMachineId();
    expect(first).toMatch(/^mach_/);
    await expect(getLocalMachineId()).resolves.toBe(first);
  });

  it("does not replace a corrupt identity with a new machine", async () => {
    const file = join(base, ".mcpjam", "harness-local", "machine.json");
    await writeFile(file, "{not-json", { mode: 0o600 });
    await expect(getLocalMachineId()).rejects.toThrow(
      GrantStateUnreadableError,
    );
    await expect(readFile(file, "utf8")).resolves.toBe("{not-json");
  });
});
