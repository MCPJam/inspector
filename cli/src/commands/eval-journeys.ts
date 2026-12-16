import type { Command } from "commander";
import {
  adoptEvalJourneyOperation,
  getEvalJourneyPinOperation,
  getEvalJourneyRevisionOperation,
  listEvalJourneysOperation,
  saveEvalJourneyOperation,
  saveEvalJourneySchema,
} from "@mcpjam/sdk/platform";
import { readJsonFlag } from "../lib/json-flag.js";
import {
  bindOperation,
  type PlatformOptions,
} from "../lib/platform-command.js";

type Options = PlatformOptions & { project: string };
type CaseOptions = Options & { suite: string; case: string };

function project(command: Command) {
  return command.requiredOption("--project <id-or-name>", "Project name or ID");
}

function benchmarkCase(command: Command) {
  return project(command)
    .requiredOption("--suite <id>", "Benchmark ID")
    .requiredOption("--case <id>", "Benchmark case ID");
}

export function registerEvalJourneyCommands(evals: Command): void {
  const journeys = evals
    .command("journeys")
    .description("Manage saved Evals Preview Journeys");

  bindOperation(
    project(
      journeys
        .command("list")
        .description("List saved Journeys")
        .option("--cursor <cursor>", "Cursor from the previous page")
        .option("--limit <count>", "Page size, from 1 to 8"),
    ),
    listEvalJourneysOperation,
    (options: Options & { cursor?: string; limit?: string }) =>
      listEvalJourneysOperation.inputSchema.parse({
        project: options.project,
        cursor: options.cursor,
        limit: options.limit === undefined ? undefined : Number(options.limit),
      }),
  );

  bindOperation(
    project(
      journeys
        .command("read")
        .description("Read a saved Journey revision")
        .requiredOption("--revision <id>", "Exact Journey revision ID"),
    ),
    getEvalJourneyRevisionOperation,
    (options: Options & { revision: string }) =>
      getEvalJourneyRevisionOperation.inputSchema.parse({
        project: options.project,
        revisionId: options.revision,
      }),
  );

  bindOperation(
    project(
      journeys
        .command("save")
        .description("Save a scripted Journey revision")
        .requiredOption(
          "--json-file <path>",
          "Journey save body in JSON, or - for stdin",
        ),
    ),
    saveEvalJourneyOperation,
    (options: Options & { jsonFile: string }) => ({
      ...saveEvalJourneySchema.parse(
        readJsonFlag("--json", undefined, options.jsonFile),
      ),
      project: options.project,
    }),
  );

  bindOperation(
    benchmarkCase(
      journeys
        .command("pin")
        .description("Read the current Journey pin on a Benchmark case"),
    ),
    getEvalJourneyPinOperation,
    (options: CaseOptions) =>
      getEvalJourneyPinOperation.inputSchema.parse({
        project: options.project,
        suiteId: options.suite,
        caseId: options.case,
      }),
  );

  bindOperation(
    benchmarkCase(
      journeys
        .command("adopt")
        .description("Pin a saved Journey revision to a Benchmark case")
        .requiredOption("--revision <id>", "Journey revision ID to adopt")
        .requiredOption(
          "--previous <id-or-none>",
          "Current Journey revision ID, or none if unpinned",
        )
        .requiredOption(
          "--case-revision <n>",
          "Current Benchmark case revision number",
        ),
    ),
    adoptEvalJourneyOperation,
    (
      options: CaseOptions & {
        revision: string;
        previous: string;
        caseRevision: string;
      },
    ) =>
      adoptEvalJourneyOperation.inputSchema.parse({
        project: options.project,
        suiteId: options.suite,
        caseId: options.case,
        revisionId: options.revision,
        previous: options.previous === "none" ? null : options.previous,
        expectedCaseRevisionNumber: Number(options.caseRevision),
      }),
  );
}
