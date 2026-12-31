import type { Command } from "commander";
import {
  estimateEvalJourneyOperation,
  runEvalJourneyOperation,
  adoptEvalJourneyOperation,
  getEvalJourneyPinOperation,
  getEvalJourneyRevisionOperation,
  listEvalJourneysOperation,
  saveEvalJourneyOperation,
  saveEvalJourneySchema,
} from "@mcpjam/sdk/platform";
import { readJsonFlag } from "../lib/json-flag.js";
import { usageError } from "../lib/output.js";
import {
  bindOperation,
  type PlatformOptions,
} from "../lib/platform-command.js";

type Options = PlatformOptions & { project?: string };
type CaseOptions = Options & { suite: string; case: string };

function project(command: Command) {
  return command.option(
    "--project <id-or-name>",
    "Project name or ID (also uses MCPJAM_PROJECT or the linked project)",
  );
}

function selectedProject(options: Options): string {
  if (options.project) return options.project;
  throw usageError(
    "Choose a project with --project, MCPJAM_PROJECT, or mcpjam cloud link.",
  );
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
        .command("run")
        .description("Run a reviewed Journey once")
        .requiredOption(
          "--json-file <path>",
          "Journey run body in JSON, or - for stdin",
        ),
    ),
    runEvalJourneyOperation,
    (options: Options & { jsonFile: string }) =>
      runEvalJourneyOperation.inputSchema.parse({
        ...runEvalJourneyOperation.inputSchema
          .omit({ project: true })
          .parse(readJsonFlag("--json", undefined, options.jsonFile)),
        project: selectedProject(options),
      }),
  );

  bindOperation(
    project(
      journeys
        .command("estimate")
        .description("Estimate a pinned Journey")
        .requiredOption(
          "--json-file <path>",
          "Journey estimate body in JSON, or - for stdin",
        ),
    ),
    estimateEvalJourneyOperation,
    (options: Options & { jsonFile: string }) =>
      estimateEvalJourneyOperation.inputSchema.parse({
        ...estimateEvalJourneyOperation.inputSchema
          .omit({ project: true })
          .parse(readJsonFlag("--json", undefined, options.jsonFile)),
        project: selectedProject(options),
      }),
  );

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
        project: selectedProject(options),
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
        project: selectedProject(options),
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
      project: selectedProject(options),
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
        project: selectedProject(options),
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
        project: selectedProject(options),
        suiteId: options.suite,
        caseId: options.case,
        revisionId: options.revision,
        previous: options.previous === "none" ? null : options.previous,
        expectedCaseRevisionNumber: Number(options.caseRevision),
      }),
  );
}
