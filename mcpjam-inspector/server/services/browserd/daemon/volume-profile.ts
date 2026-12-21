import { readFile, readdir, readlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { DriverContext } from "./browser-page";
import { clearStaleSingletonLock } from "./profile-lock";

async function lockPid(dir: string): Promise<number | undefined> {
  try {
    const target = await readlink(join(dir, "SingletonLock"));
    const pid = Number(target.match(/-(\d+)$/)?.[1]);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

async function commandLine(pid: number): Promise<string[] | undefined> {
  try {
    return (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

// Only under an external single-writer fence and the local boot claim.
// A previous attachment's host and PID can BOTH match this boot. Protect
// a surviving local Chromium, not an unrelated process reusing its PID.
export async function reclaimVolumeProfile(dir: string): Promise<void> {
  if (process.platform !== "linux")
    throw new Error("unsupported_profile_volume");
  const result = await clearStaleSingletonLock(dir, async () => {
    const pid = await lockPid(dir);
    const args = pid && (await commandLine(pid));
    return {
      pid,
      live: Boolean(args && args.includes(`--user-data-dir=${resolve(dir)}`)),
    };
  });
  if (result.heldBy) throw new Error("profile_in_use");
  if (result.failed.length) throw new Error("profile_lock_cleanup_failed");
}

export async function closeVolumeProfile(
  dir: string,
  context: DriverContext,
): Promise<void> {
  const pid = await lockPid(dir);
  if (!pid || !context.isConnected()) throw new Error("browser_not_running");
  // Playwright's persistent context close sends CDP Browser.close and waits
  // for the child. The adapter also has a timeout, so verify the disk and
  // process rather than treating a settled promise as a snapshot barrier.
  await context.close();
  if (context.isConnected() || (await commandLine(pid)))
    throw new Error("browser_not_stopped");
  if ((await readdir(dir)).some((name) => name.startsWith("Singleton")))
    throw new Error("profile_still_locked");
  const prefs = JSON.parse(
    await readFile(join(dir, "Default", "Preferences"), "utf8"),
  );
  if (prefs?.profile?.exit_type !== "Normal")
    throw new Error("profile_unclean_exit");
}
