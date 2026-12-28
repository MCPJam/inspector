/**
 * Replace a file's contents, or leave the file exactly as it was.
 *
 * Extracted from `corpus-lock.ts:writeCorpusLockAtomic`, which is now one
 * caller of this. The reasoning is that module's, restated here because it is
 * the reason this function exists rather than a plain `writeFile`:
 *
 * A file that is READ BACK — a corpus lock under `--frozen`, a suite file
 * handed to the loader — must never be half-written. A plain `writeFile` that
 * dies mid-flight (disk full, SIGINT between two `write` syscalls) leaves a
 * file that does not look broken. It looks like a lock that lost cases, or a
 * suite that lost half its tests, and the next command reports that as a real
 * change nobody made.
 *
 * So: write a temp file in the DESTINATION DIRECTORY, `fsync` it, then
 * `rename`. `rename` within one filesystem is atomic, so a reader sees either
 * the old bytes or the new ones and never a half of either. The temp file must
 * be a SIBLING — `os.tmpdir()` is frequently a different filesystem, where
 * `rename` degrades to copy-then-unlink and loses the atomicity that is the
 * entire point.
 *
 * On ANY failure the temp file is removed and the destination is untouched.
 * The error is re-thrown for the caller to classify: the two callers here
 * disagree about what a failed write MEANS (the lock's exit 3 says "no
 * comparison happened"; an export's exit 1 says "nothing was written"), and a
 * helper that picked one of those for them would be wrong for the other.
 */

import { randomBytes } from "node:crypto";
import {
  link,
  mkdir,
  open,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import path from "node:path";

export type AtomicWriteOptions = {
  /** File mode for the destination. Defaults to `0o644`. */
  mode?: number;
  /** Create the destination's parent directories first. Defaults to `false`. */
  createParents?: boolean;
  /**
   * Replace a destination that already exists. Defaults to `true`. When
   * `false`, publishing fails with `EEXIST` if the destination exists at that
   * moment, so a file another process created while the write ran is kept.
   */
  replace?: boolean;
};

/**
 * Write `body` to `destinationPath`, atomically.
 *
 * `destinationPath` is resolved against the working directory; the resolved
 * path is returned so a caller can report where the bytes actually landed.
 */
export async function writeFileAtomic(
  destinationPath: string,
  body: string,
  options: AtomicWriteOptions = {}
): Promise<string> {
  return writeFileAtomicWith(
    destinationPath,
    (file) => file.writeFile(body, "utf8"),
    options
  );
}

/**
 * {@link writeFileAtomic} for content written in pieces, such as a download
 * too large to hold in memory. `write` gets the temporary file open for
 * writing; the destination is replaced only once it resolves, and is left
 * untouched if it throws.
 */
export async function writeFileAtomicWith(
  destinationPath: string,
  write: (file: FileHandle) => Promise<void>,
  options: AtomicWriteOptions = {}
): Promise<string> {
  const resolved = path.resolve(process.cwd(), destinationPath);
  // The random suffix keeps two concurrent writers (a developer and a CI job
  // on the same checkout) from writing the same temp path and corrupting each
  // other's output.
  const temporary = `${resolved}.${process.pid}-${randomBytes(6).toString(
    "hex"
  )}.tmp`;
  // Which side of the rename a failure lands on decides whether there is a
  // temp file left to clean up, and whether the destination changed.
  let renamed = false;

  try {
    if (options.createParents) {
      await mkdir(path.dirname(resolved), { recursive: true });
    }
    const handle = await open(temporary, "wx", options.mode ?? 0o644);
    try {
      await write(handle);
      // Flush before the rename. Without this the rename can be durable while
      // the bytes it points at are not, which after a crash leaves a file that
      // exists and is empty — the failure mode this whole function exists to
      // prevent, just moved one layer down.
      await handle.sync();
    } finally {
      await handle.close();
    }
    await publish(temporary, resolved, options.replace ?? true);
    renamed = true;
    // `rename` is atomic for a READER the instant it returns, but it is not
    // yet DURABLE: the new directory entry can still be sitting in the page
    // cache. A crash in that window leaves the destination holding the
    // previous bytes — or nothing — after this function already reported
    // success. Flushing the containing directory is what closes that window,
    // and it is the second half of the recipe whose first half is the fsync
    // above.
    await syncDirectory(path.dirname(resolved));
  } catch (error) {
    // Only before the rename. Afterwards the temp NAME no longer exists, and
    // unlinking `resolved` under its new name is the last thing a failed
    // durability flush should do. Best-effort either way: the write may have
    // failed before the file existed, and a cleanup failure must not mask the
    // original error.
    if (!renamed) {
      await removeQuietly(temporary);
    }
    throw error;
  }

  return resolved;
}

/** Best-effort removal of the temp file; a failure here must not hide the real error. */
const removeQuietly = (file: string) => unlink(file).catch(() => {});

/**
 * Move the finished temp file to `destination`.
 *
 * With `replace: false` a hard link does it, because `link` fails with
 * `EEXIST` where `rename` would overwrite, and the check and the publish are
 * one step. A filesystem without hard links (FAT, some network mounts) fails
 * `link` with another code; there the rename is used, and a file created in
 * the last instant can still be replaced.
 */
async function publish(
  temporary: string,
  destination: string,
  replace: boolean
): Promise<void> {
  if (replace) {
    await rename(temporary, destination);
    return;
  }
  try {
    await link(temporary, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
    await rename(temporary, destination);
    return;
  }
  await removeQuietly(temporary);
}

/**
 * Flush a directory's entries to storage.
 *
 * Skipped on Windows, where Node cannot open a directory handle at all — the
 * call fails with `EPERM`/`EISDIR` rather than doing nothing, so attempting it
 * would turn every successful write on that platform into an error. NTFS
 * commits the directory entry as part of the rename, so there is nothing this
 * would add there.
 *
 * Everywhere else a failure PROPAGATES. A durability flush that quietly failed
 * would leave this function reporting a success it cannot vouch for, which is
 * the same class of bug the temp-file dance exists to prevent.
 */
async function syncDirectory(directoryPath: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(directoryPath, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
