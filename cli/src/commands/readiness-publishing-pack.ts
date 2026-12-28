import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Command } from "commander";
import {
  getPublishingPackOperation,
  generatePublishingPackOperation,
  updatePublishingPackOperation,
  savePublishingPackRevisionOperation,
  listPublishingPackRevisionsOperation,
  comparePublishingPackOperation,
  downloadPublishingPackOperation,
  verifyPublishingPackVideoOperation,
  publishingPackEditsSchema,
} from "@mcpjam/sdk/platform";
import { writeFileAtomicWith } from "../lib/atomic-write.js";
import { usageError, operationalError, writeResult } from "../lib/output.js";
import {
  addPlatformOptions,
  addProjectOption,
  bindOperation,
  runPlatformOperation,
  platformOptionsOf,
  type PlatformOptions,
} from "../lib/platform-command.js";
import { getGlobalOptions } from "../lib/server-config.js";

type Options = PlatformOptions & {
  project?: string;
  expectedRevision?: number;
  edits?: string;
  from?: number;
  to?: number;
  idempotencyKey?: string;
  number?: number;
  kind?: string;
  out?: string;
  before?: number;
  limit?: number;
};
function integer(value: string) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || !value.trim())
    throw usageError("Use a nonnegative integer revision.");
  return n;
}
function scope(opts: Options, submission?: string) {
  if (!submission) throw usageError("Provide the submission ID.");
  return { project: opts.project, submission };
}
function versioned(opts: Options, id?: string) {
  if (opts.expectedRevision === undefined)
    throw usageError("Pass --expected-revision (0 for a new draft).");
  return { ...scope(opts, id), expectedRevision: opts.expectedRevision };
}
export function registerPublishingPackCommands(submission: Command) {
  const pack = submission
    .command("pack")
    .description(
      "Generate, edit and download versioned marketplace publishing packs",
    )
    .addHelpText(
      "after",
      `
Generate the first upload ZIP from a saved server
  mcpjam readiness submission create --project <project> --server <server> --flow chatgpt-plugin
  mcpjam readiness submission pack generate <submission> --expected-revision 0
  mcpjam readiness submission pack show <submission>
  mcpjam readiness submission pack save <submission> --expected-revision <draft-revision> --idempotency-key <key>
  mcpjam readiness submission pack download <submission> --number <saved-revision> --kind plugin --out plugin.zip

Sign in to an organization with Directory Readiness enabled to see the pack commands.
To rehearse the saved ChatGPT ZIP, open the same submission in Inspector and start reviewer sign-in. Resume by submission ID.
For a Claude connector, create with --flow claude-connector and download --kind pack.
Use --kind pack for the team handoff, including its gap report and approved evidence.
Regenerate against the current draft revision, then compare to see which reviewer cases need another run.`,
    );
  const verb = (name: string, description: string) =>
    addProjectOption(
      pack
        .command(name)
        .argument("<submission>", "Directory submission ID")
        .description(description),
    );
  const write = (name: string, description: string) =>
    verb(name, description).requiredOption(
      "--expected-revision <number>",
      "Draft revision previously read, or 0 for the first generation",
      integer,
    );
  bindOperation(
    verb("show", "Read the current draft and missing requirements"),
    getPublishingPackOperation,
    scope,
  );
  bindOperation(
    write("generate", "Generate or refresh from the saved server connection"),
    generatePublishingPackOperation,
    versioned,
  );
  bindOperation(
    write(
      "verify-video",
      "Check the saved walkthrough from a signed-out session",
    ),
    verifyPublishingPackVideoOperation,
    versioned,
  );
  bindOperation(
    write("edit", "Apply edits to a draft").requiredOption(
      "--edits <file>",
      "JSON containing listing, cases or approvedMediaIds",
    ),
    updatePublishingPackOperation,
    (opts: Options, id) => {
      if (!opts.edits) throw usageError("Pass a JSON edits file.");
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(opts.edits, "utf8"));
      } catch {
        throw usageError("Could not read the edits file as JSON.");
      }
      const edits = publishingPackEditsSchema.safeParse(value);
      if (!edits.success) throw usageError(edits.error.message);
      return { ...versioned(opts, id), edits: edits.data };
    },
  );
  bindOperation(
    write("save", "Freeze a revision and its ZIP files").requiredOption(
      "--idempotency-key <key>",
      "Use the same key when retrying",
    ),
    savePublishingPackRevisionOperation,
    (opts: Options, id) => {
      if (!opts.idempotencyKey) throw usageError("Provide --idempotency-key.");
      return { ...versioned(opts, id), idempotencyKey: opts.idempotencyKey };
    },
  );
  bindOperation(
    verb("list", "List saved revisions and their baseline")
      .option("--before <n>", "Page before this revision", integer)
      .option("--limit <n>", "Page size", integer),
    listPublishingPackRevisionsOperation,
    (opts: Options, id) => ({
      ...scope(opts, id),
      before: opts.before,
      limit: opts.limit,
    }),
  );
  bindOperation(
    verb("compare", "Compare revisions or the current draft")
      .option("--from <n>", "Baseline revision", integer)
      .option("--to <n>", "Target revision (default is the draft)", integer),
    comparePublishingPackOperation,
    (opts: Options, id) => ({
      ...scope(opts, id),
      from: opts.from,
      to: opts.to,
    }),
  );
  const dl = addPlatformOptions(
    verb("download", "Get a download or save the exact revision bytes")
      .requiredOption("--number <n>", "Saved revision number", integer)
      .option("--kind <kind>", "pack or plugin", "pack")
      .option("--out <path>", "Write the verified ZIP to a file"),
  );
  dl.action(async (id: string, _opts: Options, command: Command) => {
    const opts = platformOptionsOf<Options>(command);
    const input = downloadPublishingPackOperation.inputSchema.safeParse({
      ...scope(opts, id),
      number: opts.number,
      kind: opts.kind,
    });
    if (!input.success) throw usageError(input.error.message);
    const global = getGlobalOptions(command);
    const result = await runPlatformOperation(
      opts,
      global.timeout,
      async (ctx) => {
        const file = await downloadPublishingPackOperation.execute(
          input.data,
          ctx,
        );
        if (!opts.out) return file;
        const response = await fetch(file.url, { signal: ctx.signal });
        if (!response.ok || !response.body)
          throw operationalError(
            "Could not download this revision. Request a fresh download and retry.",
          );
        const stream = response.body;
        const filename = await writeFileAtomicWith(opts.out, async (tmp) => {
          const digest = createHash("sha256");
          const reader = stream.getReader();
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              digest.update(part.value);
              await tmp.writeFile(part.value);
            }
          } finally {
            reader.releaseLock();
          }
          if (digest.digest("hex") !== file.sha256)
            throw operationalError(
              "The downloaded ZIP failed its checksum. Download the revision again.",
            );
        });
        return { filename, sha256: file.sha256 };
      },
      {
        quiet: global.quiet,
        announce: false,
        command: "readiness submission pack download",
      },
    );
    writeResult(result, global.format);
  });
}
