/**
 * `--secret-file` handling shared by `events subscribe` and `events watch`.
 *
 * The only place a webhook secret is written is `--secret-file`, created
 * 0600. An existing non-empty file is READ instead, so re-running a command
 * with the same file keeps the same secret.
 */

import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { generateWebhookSecret, isValidWebhookSecret } from "@mcpjam/sdk/events";
import { usageError } from "./output.js";

export interface ResolvedSecret {
  secret: string;
  source: "file" | "generated";
  path?: string;
}

export function resolveSecretFile(
  secretFile: string,
  warn: (message: string) => void,
): ResolvedSecret {
  let existing: string | undefined;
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
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      if (error instanceof Error && error.name === "CliError") throw error;
      throw usageError(`Cannot read --secret-file ${secretFile}.`, {
        source: (error as NodeJS.ErrnoException).code ?? String(error),
      });
    }
  }
  if (existing) {
    if (!isValidWebhookSecret(existing)) {
      throw usageError(
        `--secret-file ${secretFile} does not hold a valid webhook secret (whsec_ + base64 of 24–64 bytes).`,
      );
    }
    return { secret: existing, source: "file", path: secretFile };
  }
  const secret = generateWebhookSecret();
  try {
    writeFileSync(secretFile, `${secret}\n`, { mode: 0o600 });
    // `mode` applies only on creation; an existing empty file keeps its own.
    chmodSync(secretFile, 0o600);
  } catch (error) {
    throw usageError(`Cannot write --secret-file ${secretFile}.`, {
      source: (error as NodeJS.ErrnoException).code ?? String(error),
    });
  }
  return { secret, source: "generated", path: secretFile };
}
