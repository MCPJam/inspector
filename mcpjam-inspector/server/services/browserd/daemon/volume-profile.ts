import { randomUUID } from "node:crypto";
import {
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DriverContext } from "./browser-page";
import { clearStaleSingletonLock, looksLikeBrowser } from "./profile-lock";

async function lockPid(dir: string): Promise<number | undefined> {
  try {
    const target = await readlink(join(dir, "SingletonLock"));
    const pid = Number(target.match(/-(\d+)$/)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff)
      throw new Error("profile_in_use");
    return pid;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

function commandLine(pid: number): Promise<string> {
  return readFile(`/proc/${pid}/cmdline`, "utf8");
}

function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

async function mayOwnProfile(
  dir: string,
  pid: number,
  read: typeof commandLine,
) {
  if (gone(pid)) return false;
  try {
    const title = await read(pid);
    if (!title.replaceAll("\0", "").trim()) return true;
    // Preserve NUL-delimited paths verbatim. Chromium can also flatten argv
    // into a single title; a space can then be a separator or part of a path.
    const prefix = "--user-data-dir=";
    const args = title.split("\0").filter(Boolean);
    const joined = args.length === 1;
    const flags = (joined ? args[0].split(/ (?=--)/) : args).filter((arg) =>
      arg.startsWith(prefix),
    );
    if (!flags.length) {
      // Only a known non-browser can rule out a truncated command line.
      if (title.includes("--user-data-dir") || looksLikeBrowser(args[0]))
        return true;
      const exe = await readlink(`/proc/${pid}/exe`);
      return looksLikeBrowser(exe);
    }
    if (flags.length !== 1) return true;
    const path = flags[0].slice(prefix.length);
    if (!isAbsolute(path)) return true;
    if ((await realpath(path)) === (await realpath(dir))) return true;
    return joined && path.includes(" ");
  } catch {
    return true;
  }
}

// Only under an external single-writer fence and the local boot claim.
// A previous attachment's host and PID can BOTH match this boot. Protect
// a surviving local Chromium, not an unrelated process reusing its PID.
export async function reclaimVolumeProfile(
  dir: string,
  read = commandLine,
): Promise<void> {
  if (process.platform !== "linux")
    throw new Error("unsupported_profile_volume");
  const result = await clearStaleSingletonLock(dir, async () => {
    const pid = await lockPid(dir);
    return {
      pid,
      live: pid !== undefined && (await mayOwnProfile(dir, pid, read)),
    };
  });
  if (result.heldBy) throw new Error("profile_in_use");
  if (result.failed.length) throw new Error("profile_lock_cleanup_failed");
  await resetStaleCrash(dir);
}

// Chromium can carry a previous crash through subsequent clean shutdowns.
// Reset only before launch: the snapshot barrier must see this run's exit.
async function resetStaleCrash(dir: string): Promise<void> {
  const profile = join(dir, "Default");
  const path = join(profile, "Preferences");
  let contents: string;
  try {
    if (!(await lstat(profile)).isDirectory() || !(await lstat(path)).isFile())
      throw new Error("invalid_profile_preferences");
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  let prefs;
  try {
    prefs = JSON.parse(contents);
  } catch (cause) {
    // Parser errors can include private preference values in the boot log.
    throw new Error("invalid_profile_preferences", { cause });
  }
  if (prefs?.profile?.exit_type !== "Crashed") return;
  prefs.profile.exit_type = "Normal";

  const temporary = join(profile, `Preferences.${randomUUID()}`);
  try {
    await writeFile(temporary, JSON.stringify(prefs), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function closeVolumeProfile(
  dir: string,
  context: Pick<DriverContext, "isConnected" | "close">,
): Promise<void> {
  const pid = await lockPid(dir);
  if (!pid || !context.isConnected()) throw new Error("browser_not_running");
  // Playwright's persistent context close sends CDP Browser.close and waits
  // for the child. The adapter also has a timeout, so verify the disk and
  // process rather than treating a settled promise as a snapshot barrier.
  await context.close();
  if (context.isConnected() || !gone(pid))
    throw new Error("browser_not_stopped");
  // Helpers in Playwright's detached group can outlive the browser process.
  for (let attempt = 0; !gone(-pid); attempt++) {
    if (attempt >= 100) throw new Error("browser_helpers_not_stopped");
    await delay(50);
  }
  if ((await readdir(dir)).some((name) => name.startsWith("Singleton")))
    throw new Error("profile_still_locked");
  const prefs = JSON.parse(
    await readFile(join(dir, "Default", "Preferences"), "utf8"),
  );
  if (prefs?.profile?.exit_type !== "Normal")
    throw new Error("profile_unclean_exit");
}
