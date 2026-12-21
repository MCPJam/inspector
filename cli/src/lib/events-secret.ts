/**
 * `--secret-file` handling shared by `events subscribe` and `events watch`.
 *
 * The only place a webhook secret is written is `--secret-file`, created
 * 0600. An existing non-empty file is READ instead, so re-running a command
 * with the same file keeps the same secret.
 *
 * A generated secret is never written to `--secret-file` directly. It goes to
 * a 0600 temp file beside it first, so no inode at the real path ever holds
 * the secret with looser permissions, and the temp file is then linked (file
 * missing) or renamed (file empty) into place.
 */

import {
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { generateWebhookSecret, isValidWebhookSecret } from "@mcpjam/sdk/events";
import { usageError } from "./output.js";

export interface ResolvedSecret {
  secret: string;
  source: "file" | "generated";
  path?: string;
}

type FileState =
  | { kind: "missing" }
  | { kind: "empty" }
  | { kind: "secret"; secret: string };

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? String(error);
}

function readState(
  secretFile: string,
  warn: (message: string) => void,
): FileState {
  let existing: string;
  try {
    const stats = statSync(secretFile);
    if (stats.isDirectory()) throw usageError(`--secret-file is a directory: ${secretFile}`);
    existing = readFileSync(secretFile, "utf8").trim();
    // Windows reports 0o666 for every writable file and ignores chmod, so the
    // bits say nothing about who can read it and the advice cannot be followed.
    if (existing && process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
      warn(
        `Warning: ${secretFile} is readable by other users (mode ${(stats.mode & 0o777).toString(8)}); chmod 600 it.`,
      );
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "missing" };
    if (error instanceof Error && error.name === "CliError") throw error;
    throw usageError(`Cannot read --secret-file ${secretFile}.`, {
      source: errorCode(error),
    });
  }
  if (!existing) return { kind: "empty" };
  if (!isValidWebhookSecret(existing)) {
    throw usageError(
      `--secret-file ${secretFile} does not hold a valid webhook secret (whsec_ + base64 of 24–64 bytes).`,
    );
  }
  return { kind: "secret", secret: existing };
}

/**
 * Write `secret` to a fresh temp file beside `secretFile`, run `publish` on
 * it, and always remove the temp file. "wx" refuses an existing path or
 * symlink, and the random name cannot be guessed ahead of time, so a planted
 * file at that name cannot be followed or reused. The mode on creation is
 * what keeps the secret private; there is no later chmod to fail.
 */
function publishViaTemp(
  secretFile: string,
  secret: string,
  publish: (tmp: string) => void,
): void {
  const tmp = `${secretFile}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, `${secret}\n`, { flag: "wx", mode: 0o600 });
    publish(tmp);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** True when `link` cannot be used here, so `rename` is the only way to place the file. */
function linkUnsupported(code: string): boolean {
  return code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS";
}

/**
 * Exported so the tests can drive the "someone else created it first" branch,
 * which a single process cannot reach through `resolveSecretFile`.
 *
 * Create `secretFile` holding `secret`, only if nothing is at that path.
 * Returns false when something else got there first.
 */
export function createExclusive(secretFile: string, secret: string): boolean {
  let created = true;
  publishViaTemp(secretFile, secret, (tmp) => {
    try {
      // link fails with EEXIST rather than replacing, which is what makes two
      // processes starting together agree on one secret: the loser reads the
      // winner's file.
      linkSync(tmp, secretFile);
    } catch (error) {
      const code = errorCode(error);
      if (code === "EEXIST") {
        created = false;
      } else if (linkUnsupported(code) && !pathExists(secretFile)) {
        // Some filesystems (FAT, some network mounts) have no hard links.
        // rename still gives a 0600 file that is never empty, but it replaces
        // whatever appears at the path, so the two-process race is accepted
        // there.
        renameSync(tmp, secretFile);
      } else {
        throw error;
      }
    }
  });
  return created;
}

function pathExists(target: string): boolean {
  try {
    statSync(target);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

export function resolveSecretFile(
  secretFile: string,
  warn: (message: string) => void,
): ResolvedSecret {
  const state = readState(secretFile, warn);
  if (state.kind === "secret") {
    return { secret: state.secret, source: "file", path: secretFile };
  }
  const secret = generateWebhookSecret();
  try {
    if (state.kind === "missing") {
      if (createExclusive(secretFile, secret)) {
        return { secret, source: "generated", path: secretFile };
      }
      // Another process created the file after our check. Use what it holds.
      const winner = readState(secretFile, warn);
      if (winner.kind === "secret") {
        return { secret: winner.secret, source: "file", path: secretFile };
      }
      if (winner.kind === "missing") {
        // The path exists but cannot be read as a file, e.g. a dangling symlink.
        throw usageError(`Cannot write --secret-file ${secretFile}.`, {
          source: "EEXIST",
        });
      }
    }
    // The file exists but is empty. Rename a 0600 file over it so the secret is
    // never written into the old inode, whose mode we do not control. Two
    // processes starting together on the same empty file can still both
    // generate; the last rename wins and the other keeps a secret the file no
    // longer holds. Node has no portable file lock, and the setup is
    // user-created, so this is accepted. Renaming over a symlink replaces the
    // link rather than writing through it.
    publishViaTemp(secretFile, secret, (tmp) => renameSync(tmp, secretFile));
  } catch (error) {
    if (error instanceof Error && error.name === "CliError") throw error;
    throw usageError(`Cannot write --secret-file ${secretFile}.`, {
      source: errorCode(error),
    });
  }
  return { secret, source: "generated", path: secretFile };
}
