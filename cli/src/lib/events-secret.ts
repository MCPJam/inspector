/**
 * `--secret-file` handling shared by `events subscribe` and `events watch`.
 *
 * The only place a webhook secret is written is `--secret-file`, created
 * 0600. An existing non-empty file is READ instead, so re-running a command
 * with the same file keeps the same secret.
 */

import {
  closeSync,
  constants,
  fchmodSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { generateWebhookSecret, isValidWebhookSecret } from "@mcpjam/sdk/events";
import { usageError } from "./output.js";

export interface ResolvedSecret {
  secret: string;
  source: "file" | "generated";
  path?: string;
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? String(error);
}

/** The trimmed file content, or undefined when nothing is at the path. */
function readExisting(
  secretFile: string,
  warn: (message: string) => void,
): string | undefined {
  try {
    const stats = statSync(secretFile);
    if (stats.isDirectory()) throw usageError(`--secret-file is a directory: ${secretFile}`);
    const existing = readFileSync(secretFile, "utf8").trim();
    // Windows reports 0o666 for every writable file and ignores chmod, so the
    // bits say nothing about who can read it and the advice cannot be followed.
    if (existing && process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
      warn(
        `Warning: ${secretFile} is readable by other users (mode ${(stats.mode & 0o777).toString(8)}); chmod 600 it.`,
      );
    }
    return existing;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    if (error instanceof Error && error.name === "CliError") throw error;
    throw usageError(`Cannot read --secret-file ${secretFile}.`, {
      source: errorCode(error),
    });
  }
}

function validSecret(existing: string, secretFile: string): string {
  if (!isValidWebhookSecret(existing)) {
    throw usageError(
      `--secret-file ${secretFile} does not hold a valid webhook secret (whsec_ + base64 of 24–64 bytes).`,
    );
  }
  return existing;
}

export function resolveSecretFile(
  secretFile: string,
  warn: (message: string) => void,
): ResolvedSecret {
  const existing = readExisting(secretFile, warn);
  if (existing) {
    return { secret: validSecret(existing, secretFile), source: "file", path: secretFile };
  }
  const secret = generateWebhookSecret();
  let fd: number | undefined;
  try {
    if (existing === undefined) {
      // "wx" (O_CREAT|O_EXCL) fails if anything is at the path, a symlink
      // included, and creates the file at 0600, so the secret is never in a
      // file with looser permissions.
      fd = openSync(secretFile, "wx", 0o600);
    } else {
      // An empty file we did not create keeps its own mode, so tighten it
      // before the secret goes in. Windows ignores chmod bits.
      // Node has no portable file lock: two processes starting together on the
      // same empty file can both write, and the last write wins. That needs a
      // user-created empty file, or a second process reading the file in the
      // instant between another process creating it and writing to it.
      // O_NOFOLLOW: a symlink is refused rather than followed, so the file it
      // points to is never re-moded or overwritten. Windows has no such flag.
      fd = openSync(secretFile, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
      if (process.platform !== "win32") fchmodSync(fd, 0o600);
      ftruncateSync(fd, 0);
    }
    writeFileSync(fd, `${secret}\n`);
  } catch (error) {
    // A write that fails partway (a full disk) would leave part of a secret,
    // which every later run rejects as invalid. Empty the file so a rerun works.
    const cleared = fd === undefined ? true : clearFile(fd);
    if (error instanceof Error && error.name === "CliError") throw error;
    if (errorCode(error) === "ELOOP") {
      throw usageError(`--secret-file ${secretFile} is a symlink. Pass the path of the file itself.`);
    }
    if (existing === undefined && errorCode(error) === "EEXIST") {
      // Another process created the file after our check, or the path is a
      // dangling symlink.
      return adoptWinner(secretFile, warn);
    }
    throw usageError(
      cleared
        ? `Cannot write --secret-file ${secretFile}.`
        : `Cannot write --secret-file ${secretFile}, and it may hold part of a secret: empty or delete it before running again.`,
      { source: errorCode(error) },
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { secret, source: "generated", path: secretFile };
}

/** Truncate after a failed write. False when that fails too. */
function clearFile(fd: number): boolean {
  try {
    ftruncateSync(fd, 0);
    return true;
  } catch {
    // The write error is the one reported; this one only changes the advice.
    return false;
  }
}

function adoptWinner(
  secretFile: string,
  warn: (message: string) => void,
): ResolvedSecret {
  const winner = readExisting(secretFile, warn);
  if (winner) {
    return { secret: validSecret(winner, secretFile), source: "file", path: secretFile };
  }
  if (winner === "") {
    // The other process has created the file but not written the secret yet.
    // Waiting or overwriting could make the two disagree, so ask for a rerun.
    throw usageError(
      `--secret-file ${secretFile} is being created by another process. Run the command again.`,
    );
  }
  throw usageError(`Cannot write --secret-file ${secretFile}.`, { source: "EEXIST" });
}
