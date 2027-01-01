/**
 * `mcpjam cloud review`: read the sessions of an eval run worth reviewing,
 * write notes on them and propose findings. Every command runs the operation of
 * the same name, so the CLI, the SDK, REST and MCP return the same results.
 * Accepting or dismissing a finding is done by a member in the app.
 *
 *   mcpjam cloud review queue --run <id>
 *   mcpjam cloud review notes --run <id>
 *   mcpjam cloud review note --session <id> --body "Called search twice with the same query."
 *   mcpjam cloud review edit-note --note <id> --body "Called search twice."
 *   mcpjam cloud review remove-note --note <id>
 *   mcpjam cloud review propose --run <id> --findings-file findings.json
 *   mcpjam cloud review findings --accepted
 */
import type { Command } from "commander";
import {
  addSessionNoteOperation,
  getReviewQueueOperation,
  listReviewFindingsOperation,
  listSessionNotesOperation,
  proposeFindingsOperation,
  removeSessionNoteOperation,
  updateSessionNoteOperation,
} from "@mcpjam/sdk/platform";
import { readJsonFlag } from "../lib/json-flag.js";
import { usageError } from "../lib/output.js";
import { addProjectOption, bindOperation, requireExactlyOne, type PlatformOptions } from "../lib/platform-command.js";

type Options = PlatformOptions & { project?: string };

export function registerReviewCommands(cloud: Command): void {
  const review = cloud
    .command("review")
    .description("Review the sessions of an eval run: a queue to read, notes on sessions and findings.");

  bindOperation(
    addProjectOption(
      review
        .command("queue")
        .description("List the sessions of a finished eval run worth reading, each with a digest")
        .requiredOption("--run <id>", "The eval run's ID")
    ),
    getReviewQueueOperation,
    (options: Options & { run: string }) => ({ project: options.project, run: options.run })
  );

  bindOperation(
    addProjectOption(
      review
        .command("notes")
        .description("List the notes on one session, or on every session of an eval run")
        .option("--session <id>", "A session's ID")
        .option("--run <id>", "An eval run's ID")
    ),
    listSessionNotesOperation,
    (options: Options & { session?: string; run?: string }) => {
      requireExactlyOne({ "--session": options.session, "--run": options.run });
      return { project: options.project, session: options.session, run: options.run };
    }
  );

  bindOperation(
    addProjectOption(
      review
        .command("note")
        .description("Write a note on a session. It is stored as a suggestion until a member keeps it")
        .requiredOption("--session <id>", "The session's ID")
        .option("--body <text>", "What you saw, up to 2,000 characters", "")
        .option("--kind <kind>", "note, or nothing_to_note when the session needs none", "note")
        .option(
          "--anchor <json>",
          'Where the note points, as JSON: {"kind":"session"}, {"kind":"turn","promptIndex":0}, {"kind":"tool","toolName":"search"} or {"kind":"missing","expected":"search"}'
        )
    ),
    addSessionNoteOperation,
    (options: Options & { session: string; body: string; kind: string; anchor?: string }) => {
      const kind = (["note", "nothing_to_note"] as const).find((k) => k === options.kind);
      if (!kind) throw usageError("--kind must be note or nothing_to_note.");
      const anchor = options.anchor === undefined ? { kind: "session" as const } : readJsonFlag("--anchor", options.anchor);
      return {
        project: options.project,
        session: options.session,
        kind,
        body: options.body,
        anchor: anchor as { kind: "session" },
      };
    }
  );

  bindOperation(
    addProjectOption(
      review
        .command("edit-note")
        .description("Replace the text of a note you wrote through the API, CLI or MCP")
        .requiredOption("--note <id>", "The note's ID")
        .requiredOption("--body <text>", "The new text, up to 2,000 characters")
    ),
    updateSessionNoteOperation,
    (options: Options & { note: string; body: string }) => ({ project: options.project, note: options.note, body: options.body })
  );

  bindOperation(
    addProjectOption(
      review
        .command("remove-note")
        .description("Remove a note you wrote through the API, CLI or MCP")
        .requiredOption("--note <id>", "The note's ID")
    ),
    removeSessionNoteOperation,
    (options: Options & { note: string }) => ({ project: options.project, note: options.note })
  );

  bindOperation(
    addProjectOption(
      review
        .command("propose")
        .description("Propose findings for an eval run. A member accepts or dismisses each in the app")
        .requiredOption("--run <id>", "The eval run's ID")
        .option("--findings <json>", 'A JSON list: [{"title":"...","definition":"...","noteIds":[],"sessionIds":[]}]')
        .option("--findings-file <path>", "The findings, read from a file (- for stdin)")
    ),
    proposeFindingsOperation,
    (options: Options & { run: string; findings?: string; findingsFile?: string }) => {
      requireExactlyOne({ "--findings": options.findings, "--findings-file": options.findingsFile });
      const findings = readJsonFlag("--findings", options.findings, options.findingsFile);
      if (!Array.isArray(findings)) throw usageError("--findings must be a JSON list.");
      return { project: options.project, run: options.run, findings };
    }
  );

  bindOperation(
    addProjectOption(
      review
        .command("findings")
        .description("List an eval run's findings and suggestions, or the project's accepted findings")
        .option("--run <id>", "An eval run's ID")
        .option("--accepted", "The project's accepted findings")
    ),
    listReviewFindingsOperation,
    (options: Options & { run?: string; accepted?: boolean }) => {
      requireExactlyOne({ "--run": options.run, "--accepted": options.accepted ? true : undefined });
      return { project: options.project, run: options.run, status: options.accepted ? ("accepted" as const) : undefined };
    }
  );
}
