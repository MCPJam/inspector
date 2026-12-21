import {
  mkdtemp,
  mkdir,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readBrowserdConfig } from "../config";
import { closeVolumeProfile, reclaimVolumeProfile } from "../volume-profile";

const linux = it.skipIf(process.platform !== "linux");

linux.each([
  "chrome --user-data-dir=PROFILE --no-first-run\0",
  "chrome --user-data-dir=PROFILE",
  "chrome\0--user-data-dir=PROFILE\0--no-first-run\0",
  "chrome --user-data-dir=PROFILE/missing",
  "chrome --user-data-dir=PROFILE --user-data-dir=/tmp",
  "chrome --no-first-run",
  "",
])("preserves a live or uncertain lock for %j", async (title) => {
  const dir = await mkdtemp(join(tmpdir(), "profile-"));
  try {
    const alias = join(dir, "alias with spaces");
    await symlink(dir, alias);
    const lock = join(dir, "SingletonLock");
    const owner = `${hostname()}-${process.pid}`;
    await symlink(owner, lock);
    await expect(
      reclaimVolumeProfile(dir, async () => title.replace("PROFILE", alias)),
    ).rejects.toThrow("profile_in_use");
    expect(await readlink(lock)).toBe(owner);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

linux("waits for the browser process group, not just its leader", async () => {
  const dir = await mkdtemp(join(tmpdir(), "profile-"));
  const pid = 12345;
  let probes = 0;
  const kill = vi.spyOn(process, "kill").mockImplementation((id, signal) => {
    expect(signal).toBe(0);
    if (id === -pid && ++probes === 1) return true;
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  });
  try {
    const lock = join(dir, "SingletonLock");
    await symlink(`previous-${pid}`, lock);
    await mkdir(join(dir, "Default"));
    await writeFile(
      join(dir, "Default", "Preferences"),
      '{"profile":{"exit_type":"Normal"}}',
    );
    let connected = true;
    await closeVolumeProfile(dir, {
      isConnected: () => connected,
      close: async () => {
        connected = false;
        await rm(lock);
      },
    });
    expect(probes).toBe(2);
  } finally {
    kill.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it("requires explicit single-writer configuration and persistent mode", () => {
  const env = {
    MCPJAM_BROWSERD_TOKEN: "test",
    MCPJAM_BROWSERD_SINGLE_WRITER: "1",
  };
  expect(readBrowserdConfig(env).singleWriter).toBe(true);
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_EPHEMERAL: "true" })
      .singleWriter,
  ).toBeFalsy();
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_SINGLE_WRITER: "true" })
      .singleWriter,
  ).toBeFalsy();
});

it.skipIf(process.platform !== "linux")(
  "reclaims only singleton files on local PID reuse",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "profile-"));
    try {
      await symlink(`${hostname()}-${process.pid}`, join(dir, "SingletonLock"));
      for (const name of ["SingletonCookie", "SingletonSocket", "Local State"])
        await writeFile(join(dir, name), "");
      await reclaimVolumeProfile(dir);
      expect(await readdir(dir)).toEqual(["Local State"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
