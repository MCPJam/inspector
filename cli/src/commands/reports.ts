/**
 * `mcpjam cloud reports`: start an evaluation report on a saved server, read
 * it, list the project's reports, answer the step a report waits at and
 * export a published version as a PDF. Every command runs the operation of
 * the same name, so the CLI, the SDK, REST and MCP return the same results.
 * Reports are in beta.
 *
 *   mcpjam cloud reports create --server "Acme Notes" --product "Acme Notes" --website https://acme-notes.example
 *   mcpjam cloud reports get --report <id>
 *   mcpjam cloud reports continue --report <id> --step inventory_review --action approve --inventory-file inventory.json
 *   mcpjam cloud reports continue --report <id> --step goals_review --action approve --goals-file goals.json
 *   mcpjam cloud reports export --report <id>
 */
import { Option, type Command } from "commander";
import {
  EVALUATION_REPORT_ACTIONS,
  EVALUATION_REPORT_STEPS,
  EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS,
} from "@mcpjam/sdk/contract";
import {
  continueReportOperation,
  createReportOperation,
  exportReportOperation,
  getReportOperation,
  listReportsOperation,
  type PlatformOperation,
} from "@mcpjam/sdk/platform";
import { readJsonFlag } from "../lib/json-flag.js";
import { usageError } from "../lib/output.js";
import {
  addProjectOption,
  bindOperation,
  parseIntegerOption,
  type PlatformOptions,
} from "../lib/platform-command.js";

type Options = PlatformOptions & { project?: string };

/**
 * Approving goals_review launches the swarm run and the conformance run
 * before it answers, which can outlast the 30s probe default.
 */
const CONTINUE_TIMEOUT_MS = 120_000;
const CONTINUE_TIMEOUT_ADVICE =
  "The report may have moved on without this command seeing it. With the same --project, read it with " +
  "`mcpjam cloud reports get --report <id>` and answer the step it is at now. Answering a step the report has left is refused, so the runs can't be launched twice.";

/**
 * The first export of a version prints it in Chromium, twice, and uploads the
 * file, which can outlast the 30s default for a long report.
 */
const EXPORT_TIMEOUT_MS = 120_000;
const EXPORT_TIMEOUT_ADVICE =
  "The export may still be printing the PDF. Run the same command again in a minute. Once the file is stored, an export returns it at once.";

/**
 * The input held to the operation's schema, so a mistyped flag or a malformed
 * edit file fails here with a usage error instead of a 400 after the
 * project and server reads.
 */
function checked<TInput>(
  operation: PlatformOperation<TInput, unknown>,
  raw: unknown,
): TInput {
  const parsed = operation.inputSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
  throw usageError(`Invalid input: ${detail}`);
}

/** JSON from `--<edit>` or `--<edit>-file`, or undefined when neither is given. */
function editFlag(flag: string, inline?: string, file?: string): unknown {
  if (inline === undefined && file === undefined) return undefined;
  return readJsonFlag(flag, inline, file);
}

export function registerReportsCommands(cloud: Command): void {
  const reports = cloud
    .command("reports")
    .description(
      "Evaluation reports (beta): find a product's features, run its goals in hosted clients and publish a report, with three checkpoints a person approves.",
    );

  bindOperation(
    addProjectOption(
      reports
        .command("create")
        .description(
          "Start a report on a saved server. It searches for the product's features, then waits at inventory_review for you to approve them",
        )
        .requiredOption(
          "--server <id-or-name>",
          "The saved server to evaluate. It needs a URL",
        )
        .requiredOption("--product <name>", "The product's name")
        .requiredOption("--website <url>", "The product's website")
        .option(
          "--idempotency-key <key>",
          "Replay guard: a retry with the same key returns the report it already started",
        ),
    ),
    createReportOperation,
    (
      options: Options & {
        server: string;
        product: string;
        website: string;
        idempotencyKey?: string;
      },
    ) =>
      checked(createReportOperation, {
        project: options.project,
        server: options.server,
        productName: options.product,
        website: options.website,
        idempotencyKey: options.idempotencyKey,
      }),
  );

  bindOperation(
    addProjectOption(
      reports
        .command("get")
        .description(
          "Read a report: its step, what a checkpoint waits on, its approvals and launch, its versions and one version's document",
        )
        .requiredOption("--report <id>", "The report's ID")
        // Not --version: the program's own --version would take it.
        .option(
          "--report-version <n>",
          "A version's number, to read its document. Defaults to the latest",
        ),
    ),
    getReportOperation,
    (options: Options & { report: string; reportVersion?: string }) =>
      checked(getReportOperation, {
        project: options.project,
        report: options.report,
        version: parseIntegerOption(options.reportVersion, "--report-version", {
          min: 1,
        }),
      }),
  );

  bindOperation(
    addProjectOption(
      reports
        .command("list")
        .description(
          "List the project's reports, newest first, with each one's step",
        )
        .option("--server <id-or-name>", "Only this server's reports")
        .option("--query <text>", "Find a product name or exact report ID")
        .option("--cursor <cursor>", "Continue the same project, server and search")
        .option("--limit <n>", "At most this many, 1 to 100 (default 50)"),
    ),
    listReportsOperation,
    (options: Options & { server?: string; limit?: string; cursor?: string; query?: string }) =>
      checked(listReportsOperation, {
        project: options.project,
        server: options.server,
        cursor: options.cursor,
        query: options.query,
        limit: parseIntegerOption(options.limit, "--limit", {
          min: 1,
          max: 100,
        }),
      }),
  );

  bindOperation(
    addProjectOption(
      reports
        .command("continue")
        .description(
          "Save edits, approve a checkpoint, retry a failed launch, redraft, or cancel. Approving goals_review launches the swarm and conformance runs",
        )
        .requiredOption("--report <id>", "The report's ID")
        .addOption(
          new Option(
            "--step <step>",
            "The step you are answering, as you last read it",
          )
            .choices(EVALUATION_REPORT_STEPS)
            .makeOptionMandatory(),
        )
        .addOption(
          new Option(
            "--action <action>",
            "save planning edits, approve, retry a failed launch, redraft or cancel",
          )
            .choices(EVALUATION_REPORT_ACTIONS)
            .makeOptionMandatory(),
        )
        .option(
          "--inventory <json>",
          'Approving inventory_review: {"features":[{"name":"...","surface":"ui","sources":[{"url":"https://..."}]}]}',
        )
        .option(
          "--inventory-file <path>",
          "The inventory, read from a file (- for stdin)",
        )
        .option(
          "--goals <json>",
          'Approving goals_review: goalIds, either environmentIds or hostIds, sessionsPerGoal and testAccount',
        )
        .option(
          "--goals-file <path>",
          "The goals, read from a file (- for stdin)",
        )
        .option("--planning-revision <n>", "The saved planning revision you reviewed, starting at 0")
        .option("--planning <json>", "Planning edits to save, containing inventory or goals")
        .option("--planning-file <path>", "Planning edits from a file (- for stdin)")
        .addOption(new Option("--test-account <answer>", "Fresh answer when approving saved goals")
          .choices(EVALUATION_REPORT_TEST_ACCOUNT_ANSWERS))
        .option("--report-version <n>", "The version you reviewed before publishing or re-drafting")
        .option(
          "--review <json>",
          'Approving report_review, or with redraft: {"verdicts":[...],"exclusions":[...],"severities":[...]}',
        )
        .option(
          "--review-file <path>",
          "The review, read from a file (- for stdin)",
        ),
    ),
    continueReportOperation,
    (
      options: Options & {
        report: string;
        step: string;
        action: string;
        inventory?: string;
        inventoryFile?: string;
        reportVersion?: string;
        planningRevision?: string;
        planning?: string;
        planningFile?: string;
        testAccount?: "yes" | "no";
        goals?: string;
        goalsFile?: string;
        review?: string;
        reviewFile?: string;
      },
    ) =>
      checked(continueReportOperation, {
        project: options.project,
        report: options.report,
        step: options.step,
        action: options.action,
        expectedPlanningRevision: parseIntegerOption(options.planningRevision, "--planning-revision", { min: 0 }),
        planning: editFlag("--planning", options.planning, options.planningFile),
        testAccount: options.testAccount === undefined ? undefined : options.testAccount === "yes",
        version: parseIntegerOption(options.reportVersion, "--report-version", { min: 1 }),
        inventory: editFlag(
          "--inventory",
          options.inventory,
          options.inventoryFile,
        ),
        goals: editFlag("--goals", options.goals, options.goalsFile),
        review: editFlag("--review", options.review, options.reviewFile),
      }),
    {
      defaultTimeoutMs: CONTINUE_TIMEOUT_MS,
      timeoutAdvice: CONTINUE_TIMEOUT_ADVICE,
    },
  );

  bindOperation(
    addProjectOption(
      reports
        .command("export")
        .description(
          "Export a published version as a PDF and return a signed link to it. The first export prints the file; later ones return the same file",
        )
        .requiredOption("--report <id>", "The report's ID")
        .option(
          "--report-version <n>",
          "A published version's number. Defaults to the newest published version",
        ),
    ),
    exportReportOperation,
    (options: Options & { report: string; reportVersion?: string }) =>
      checked(exportReportOperation, {
        project: options.project,
        report: options.report,
        version: parseIntegerOption(options.reportVersion, "--report-version", {
          min: 1,
        }),
      }),
    {
      defaultTimeoutMs: EXPORT_TIMEOUT_MS,
      timeoutAdvice: EXPORT_TIMEOUT_ADVICE,
    },
  );
}
