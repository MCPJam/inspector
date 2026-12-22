import {
  mkdtemp,
  mkdir,
  readFile,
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
    await mkdir(join(dir, "Default"));
    const path = join(dir, "Default", "Preferences");
    const crashed = '{"profile":{"exit_type":"Crashed"}}';
    await writeFile(path, crashed);
    await expect(
      reclaimVolumeProfile(dir, async () => title.replace("PROFILE", alias)),
    ).rejects.toThrow("profile_in_use");
    expect(await readlink(lock)).toBe(owner);
    expect(await readFile(path, "utf8")).toBe(crashed);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

linux(
  "leaves malformed preferences intact without logging their contents",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "profile-"));
    try {
      await mkdir(join(dir, "Default"));
      const path = join(dir, "Default", "Preferences");
      await writeFile(path, "not-json");
      await expect(reclaimVolumeProfile(dir)).rejects.toThrow(
        /^invalid_profile_preferences$/,
      );
      expect(await readFile(path, "utf8")).toBe("not-json");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

linux.each([
  ["Crashed", "Normal"],
  ["Normal", "Normal"],
  ["Crashed", "Crashed"],
])(
  "reclaims %s and checks this run's %s exit after the process group stops",
  async (previous, current) => {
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
      await mkdir(join(dir, "Default"));
      const path = join(dir, "Default", "Preferences");
      const prefs = (exit_type: string) => ({
        profile: { exit_type, name: "test" },
        other: true,
      });
      await writeFile(path, JSON.stringify(prefs(previous)));
      await reclaimVolumeProfile(dir);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(prefs("Normal"));
      await symlink(`current-${pid}`, lock);
      let connected = true;
      const closing = closeVolumeProfile(dir, {
        isConnected: () => connected,
        close: async () => {
          connected = false;
          if (current === "Crashed")
            await writeFile(path, JSON.stringify(prefs(current)));
          await rm(lock);
        },
      });
      if (current === "Crashed")
        await expect(closing).rejects.toThrow("profile_unclean_exit");
      else await closing;
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(prefs(current));
      expect(probes).toBe(2);
    } finally {
      kill.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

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
