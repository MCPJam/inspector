/**
 * `mcpjam cloud sessions export` and `export-status`: the full, uncut
 * transcripts of a swarm run, an eval run or listed sessions, downloaded
 * into one JSON Lines file with one session per line.
 *
 * `export` requests the export (or picks up `--export <id>`) and waits for it
 * with the API's own 25-second waits, for up to 30 minutes. It then streams
 * each part, in order, into a temporary file beside `--out`, checks each
 * part's size, and renames the file into place only once every part is in.
 * A part can be 16 MiB and an export 2 GiB, so no part is held in memory.
 * The file holds conversations, so only its owner can read it. With
 * `--destination` the export is written into that bucket instead, and the
 * command prints its manifest key and object keys.
 */
import { existsSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import {
  getSessionExportOperation,
  requestSessionExportOperation,
  type PlatformSessionExport,
  type PlatformSessionExportObjectPart,
  type PlatformSessionExportPart,
} from "@mcpjam/sdk/platform";
import { writeFileAtomicWith } from "../lib/atomic-write.js";
import { resolveCloudProjectArgs } from "../lib/cloud-scope.js";
import {
  CliError,
  operationalError,
  usageError,
  writeResult,
} from "../lib/output.js";
import {
  addProjectOption,
  bindOperation,
  platformOptionsOf,
  runPlatformOperation,
  type PlatformOperationContext,
  type PlatformOptions,
} from "../lib/platform-command.js";
import { getGlobalOptions } from "../lib/server-config.js";

const WAIT_SECONDS = 25;
const MAX_WAIT_MS = 30 * 60_000;
/** Each request may wait 25 seconds server-side, so the default leaves room. */
const REQUEST_TIMEOUT_MS = 60_000;
/** 16 MiB at about 30 KB/s. */
const PART_TIMEOUT_MS = 10 * 60_000;

type ExportOptions = PlatformOptions & {
  project?: string;
  swarmRun?: string;
  evalRun?: string;
  session?: string[];
  export?: string;
  destination?: string;
  out?: string;
  force?: boolean;
};

/** Where the export goes: a local file, or the destination's bucket. */
function outputOf(options: ExportOptions): string | undefined {
  if (options.destination !== undefined) {
    if (options.out !== undefined || options.export !== undefined) {
      throw usageError(
        "A --destination export is written to the bucket. Pass it without --out or --export.",
      );
    }
    return undefined;
  }
  if (options.out === undefined && options.export === undefined) {
    throw usageError(
      "Pass --out <file> to download the export, or --destination <id> to write it to a bucket.",
    );
  }
  const out = options.out === undefined ? undefined : path.resolve(options.out);
  if (out !== undefined && !options.force && existsSync(out)) {
    throw usageError(`${out} already exists. Pass --force to replace it.`);
  }
  return out;
}

/** The summary for an export written to a destination: keys, not links. */
function inBucket(current: PlatformSessionExport, destinationId: string) {
  const parts = (current.parts ?? []) as PlatformSessionExportObjectPart[];
  return {
    exportId: current.exportId,
    destinationId,
    manifestKey: current.manifestKey ?? null,
    objectKeys: parts.flatMap((part) => part.objectKey ?? []),
    sessions: current.exportedCount,
    bytes: current.totalBytes,
    parts: parts.length,
    skipped: current.skipped,
  };
}

/** The one thing to export, or the export to pick up (`exportId`). */
function selectionOf(options: ExportOptions) {
  const named = [
    options.swarmRun,
    options.evalRun,
    options.session,
    options.export,
  ].filter((value) => value !== undefined);
  if (named.length !== 1) {
    throw usageError(
      "Name exactly one of --swarm-run, --eval-run, --session or --export.",
    );
  }
  return {
    swarmRunId: options.swarmRun,
    evalRunId: options.evalRun,
    sessionIds: options.session,
    exportId: options.export,
  };
}

/** Streams one part onto the end of `file`; returns the bytes written. */
async function appendPart(
  file: FileHandle,
  part: PlatformSessionExportPart,
  exportId: string,
  timeoutMs: number,
): Promise<number> {
  const retry = `Run the command again with --export ${exportId} for fresh links.`;
  if (!part.url) {
    throw operationalError(
      `Part ${part.index} of export ${exportId} has no download link. ${retry}`,
    );
  }
  let received = 0;
  try {
    const response = await fetch(part.url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok || !response.body) {
      throw operationalError(
        `Could not download part ${part.index} of export ${exportId} (HTTP ${response.status}). ${retry}`,
      );
    }
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > part.bytes) {
        await reader.cancel();
        break;
      }
      // `write` may take only part of a chunk; `writeFile` takes all of it.
      await file.writeFile(value);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw operationalError(
      `Could not download part ${part.index} of export ${exportId}: ${
        error instanceof Error ? error.message : String(error)
      }. ${retry}`,
    );
  }
  if (received !== part.bytes) {
    throw operationalError(
      `Part ${part.index} of export ${exportId} came to ${received} bytes, not the ${part.bytes} expected, so nothing was written. ${retry}`,
    );
  }
  return received;
}

export function registerSessionsExportCommands(sessions: Command): void {
  addProjectOption(
    sessions
      .command("export")
      .description(
        "Download the full, uncut transcripts of a finished swarm run, a finished eval run or listed sessions into one JSON Lines file, one session per line: OpenTelemetry GenAI messages plus a toolCalls index. Waits up to 30 minutes for the export to build. A downloaded export is private to you and deleted after 24 hours; one written to a destination follows that bucket's own policy.",
      )
      .option(
        "--swarm-run <swarmRunId>",
        "Export every session of this swarm run",
      )
      .option("--eval-run <evalRunId>", "Export every session of this eval run")
      .option(
        "--session <sessionId...>",
        "Export these sessions (up to 500; repeatable)",
      )
      .option(
        "--export <exportId>",
        "Download an export you already requested, such as one that took longer than 30 minutes",
      )
      .option("--out <file>", "Where to write the JSON Lines file")
      .option("--force", "Replace --out if it already exists")
      .option(
        "--destination <destinationId>",
        "Write the export into this export destination instead of downloading it, and print its object keys",
      ),
  ).action(async (options: ExportOptions, command: Command) => {
    const globalOptions = getGlobalOptions(command, REQUEST_TIMEOUT_MS);
    const { exportId: pickUp, ...selection } = selectionOf(options);
    const out = outputOf(options);
    const platformOptions = platformOptionsOf<ExportOptions>(command);
    const resolved = resolveCloudProjectArgs({
      project: platformOptions.project,
    });
    const call = <T>(
      execute: (context: PlatformOperationContext) => Promise<T>,
      announce: boolean,
    ) =>
      runPlatformOperation(platformOptions, globalOptions.timeout, execute, {
        announce,
        quiet: globalOptions.quiet,
        projectScope: resolved.projectScope,
        command: "cloud sessions export",
      });

    const first = await call(
      ({ client, signal }) =>
        pickUp === undefined
          ? requestSessionExportOperation.execute(
              {
                ...selection,
                project: resolved.project,
                destinationId: options.destination,
                waitSeconds: WAIT_SECONDS,
              },
              { client, signal },
            )
          : getSessionExportOperation.execute(
              {
                project: resolved.project,
                exportId: pickUp,
                waitSeconds: WAIT_SECONDS,
              },
              { client, signal },
            ),
      true,
    );
    const projectId = first.project.id;
    let current: PlatformSessionExport = first.sessionExport;
    const { exportId } = current;
    if (current.status === "running" && !globalOptions.quiet) {
      process.stderr.write(
        `Export ${exportId} is building. Waiting up to 30 minutes.\n`,
      );
    }
    const waitUntil = Date.now() + MAX_WAIT_MS;
    while (current.status === "running") {
      if (Date.now() >= waitUntil) {
        throw operationalError(
          `Export ${exportId} is still building after 30 minutes. Run this command again with --export ${exportId} to keep waiting.`,
          { exportId },
        );
      }
      current = await call(
        ({ client, signal }) =>
          client.getSessionExport(
            { projectId, exportId, waitSeconds: WAIT_SECONDS },
            { signal },
          ),
        false,
      );
    }
    if (current.status === "failed") {
      throw operationalError(
        `Export ${exportId} failed. ${current.error?.message ?? "Request a new export."}`,
        { exportId, error: current.error },
      );
    }

    if (current.destinationId !== undefined) {
      writeResult(
        inBucket(current, current.destinationId),
        globalOptions.format,
      );
      return;
    }
    if (out === undefined) {
      throw operationalError(
        `Export ${exportId} is served as files. Run this command again with --out <file> to download it.`,
        { exportId },
      );
    }
    const parts = (current.parts ?? [])
      .filter((part): part is PlatformSessionExportPart => "url" in part)
      .sort((a, b) => a.index - b.index);
    const partTimeoutMs = Math.max(globalOptions.timeout, PART_TIMEOUT_MS);
    let bytes = 0;
    let written: string;
    try {
      written = await writeFileAtomicWith(
        out,
        async (file) => {
          for (const part of parts) {
            bytes += await appendPart(file, part, exportId, partTimeoutMs);
          }
        },
        { mode: 0o600, replace: options.force === true },
      );
    } catch (error) {
      if (error instanceof CliError) throw error;
      // Someone created --out while the export ran; keep their file.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw usageError(
          `${out} was created while the export ran. Pass --force to replace it, or rerun with --export ${exportId} and another --out.`,
        );
      }
      throw operationalError(
        `Could not write ${out}: ${error instanceof Error ? error.message : String(error)}`,
        { exportId },
      );
    }
    writeResult(
      {
        exportId,
        path: written,
        sessions: current.exportedCount,
        bytes,
        parts: parts.length,
        skipped: current.skipped,
      },
      globalOptions.format,
    );
  });

  bindOperation(
    addProjectOption(
      sessions
        .command("export-status")
        .description(
          "Print a session export's status and counts. Once it is ready, this also prints fresh part links that work without credentials for about an hour.",
        )
        .argument("<exportId>", "The export id `sessions export` printed"),
    ),
    getSessionExportOperation,
    (options: PlatformOptions & { project?: string }, exportId) => ({
      project: options.project,
      exportId: exportId ?? "",
    }),
  );
}
