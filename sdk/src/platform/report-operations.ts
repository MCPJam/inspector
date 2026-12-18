/**
 * The evaluation report operations: start a report on a saved server, read
 * it, list a project's reports, answer the step it waits at and export a
 * published version as a PDF. A report finds the product's features
 * (checkpoint 1), proposes personas and goals (checkpoint 2), runs one swarm
 * run with a conformance run, drafts the report when the runs settle and
 * publishes it after a review (checkpoint 3). Every one is behind the
 * `evaluation-reports` beta, which the backend answers.
 */
import { z } from "zod";
import {
  EVALUATION_REPORT_ACTIONS,
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_SEVERITIES,
  EVALUATION_REPORT_STEPS,
  EVALUATION_REPORT_SURFACES,
  evaluationReportActionAllowed,
  type EvaluationReportAction,
} from "../contract/evaluation-report-vocabulary.js";
import { itemId } from "../contract/evaluation-report-template.js";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveLiveServer,
  resolveProjectOrThrow,
  resolveSavedServer,
  toSelectedProjectInfo,
  toServerInfo,
  type ResolvedServerInfo,
} from "./operation-support.js";
import { derivePermalinks, type PlatformResourceRef } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type {
  PlatformReport,
  PlatformReportClients,
  PlatformReportPdf,
  PlatformReportSummary,
} from "./report-types.js";

const text = z.string().trim().min(1);
const note = z.string().trim().min(1).max(1_000);
const project = text.optional().describe(PROJECT_SELECTOR_DESCRIPTION);
const report = text.describe(
  "The report's ID, as create_report or list_reports returns it."
);
const webAddress = text
  .max(2_048)
  .refine(
    (value) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol),
    "Use a full http or https address."
  );

const createInput = z.object({
  project,
  server: text.describe(
    "The saved server to evaluate (name or ID). It needs a URL: hosted clients connect to it."
  ),
  productName: text
    .max(120)
    .describe("The product's name. The search and the report use it."),
  website: webAddress.describe(
    "The product's website. Its pages are read beside the search results."
  ),
  idempotencyKey: text
    .max(200)
    .optional()
    .describe(
      "Replay guard. A retry with the same key returns the report it already started."
    ),
});
const getInput = z.object({
  project,
  report,
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "A version's number, to read its document. Defaults to the latest."
    ),
});
const listInput = z.object({
  project,
  cursor: z
    .string()
    .min(1)
    .max(8192)
    .optional()
    .describe("Continue a page with the same project, server and query."),
  query: z
    .string()
    .max(120)
    .optional()
    .describe("Find a report by its product name or exact report ID."),
  server: text.optional().describe("Only this server's reports (name or ID)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("At most this many, newest first. Defaults to 50."),
});

const inventoryInput = z
  .object({
    features: z
      .array(
        z.object({
          id: itemId
            .optional()
            .describe(
              "Keep a proposed feature's ID (letters, digits, - and _); leave it out for a new one."
            ),
          name: text.max(120),
          surface: z.enum(EVALUATION_REPORT_SURFACES),
          description: z.string().trim().max(1_000).optional(),
          sources: z
            .array(
              z.object({
                url: webAddress,
                title: z.string().trim().max(200).optional(),
                sourceId: text
                  .optional()
                  .describe(
                    "A page the coverage step read, by its inventory ID."
                  ),
              })
            )
            .min(1)
            .max(10)
            .describe("1 to 10 pages that show the feature."),
        })
      )
      .min(1)
      .max(100),
  })
  .describe(
    "Approving inventory_review: the whole inventory as approved, 1 to 100 features."
  );

const MAX_GOALS = 50;

const draftInput = z.object({
  draftId: text,
  featureIds: z.array(text),
  persona: z
    .union([
      z.object({ personaId: text }),
      z.object({
        name: text,
        role: text,
        // As the backend takes it, so a proposed draft goes back as returned:
        // up to 2,000 characters, and empty reads as none.
        notes: z.string().trim().max(2_000).optional(),
      }),
    ])
    .describe(
      "The drafted persona as returned, or { personaId } to give the goal an existing persona instead."
    ),
  goal: z.object({ name: text.optional(), goal: text }),
  noMcpTool: z
    .boolean()
    .optional()
    .describe(
      "Whether no listed MCP tool obviously does a cited feature. A proposed draft keeps the proposal's value."
    ),
});

const reportClients = z.array(text).min(1).max(10);
const chooseReportClients =
  "Choose clients with either environmentIds or hostIds, exactly one of the two.";

function hasOneClientSelection(clients: {
  environmentIds?: string[];
  hostIds?: string[];
}): clients is PlatformReportClients {
  return (
    (clients.environmentIds !== undefined) !== (clients.hostIds !== undefined)
  );
}

const goalsInput = z
  .object({
    personaIds: z
      .array(text)
      .max(50)
      .optional()
      .describe("Existing personas chosen (list_personas)."),
    goalIds: z
      .array(text)
      .max(MAX_GOALS)
      .describe(
        "Existing goals to run (list_goals, or get_report's proposals.goals). May be empty when drafts are sent."
      ),
    drafts: z
      .array(draftInput)
      .max(MAX_GOALS)
      .optional()
      .describe(
        "Drafted personas and goals to save and run: send get_report's proposals.drafts back as returned, edited or not, leaving out the ones to drop."
      ),
    environmentIds: reportClients
      .optional()
      .describe(
        "Choose 1 to 10 environments that include the report's server. Omit hostIds."
      ),
    hostIds: reportClients
      .optional()
      .describe(
        "Choose 1 to 10 project hosts. Each evaluates only the report's server. Omit environmentIds."
      ),
    sessionsPerGoal: z
      .number()
      .int()
      .min(1)
      .max(5)
      .describe("Sessions per goal and client, 1 to 5."),
    judgeModel: text
      .optional()
      .describe("The judge model. It is saved on every chosen goal."),
    testAccount: z
      .boolean()
      .describe(
        "Whether the account connected to the server is a test account. Sessions create prefixed records in it either way."
      ),
  })
  .refine(hasOneClientSelection, chooseReportClients)
  .refine(({ goalIds, drafts = [] }) => {
    const goals = goalIds.length + drafts.length;
    return goals >= 1 && goals <= MAX_GOALS;
  }, `Choose 1 to ${MAX_GOALS} goals to run, drafts included.`)
  .describe(
    "Approving goals_review: the goals and drafts to run, 1 to 50 in all, the clients and launch settings. The test-account answer is required."
  );

const planningGoalFields = {
  personaIds: z.array(text).max(50),
  goalIds: goalsInput.shape.goalIds,
  drafts: goalsInput.shape.drafts,
  sessionsPerGoal: goalsInput.shape.sessionsPerGoal,
  judgeModel: goalsInput.shape.judgeModel,
};
const plannedClients = z.array(text).max(10);

/** Accepted by the SDK and the v1 route. A draft never contains a consent answer. */
export const reportPlanningInputSchema = z.union([
  z.strictObject({
    inventory: z.strictObject({
      features: z.array(inventoryInput.shape.features.element).max(100),
    }),
  }),
  z.strictObject({
    goals: z.union([
      z.strictObject({ ...planningGoalFields, hostIds: plannedClients }),
      z.strictObject({ ...planningGoalFields, environmentIds: plannedClients }),
    ]),
  }),
]);

export const reportReviewInputSchema = z
  .object({
    verdicts: z
      .array(
        z.object({ runId: text, agrees: z.boolean(), note: note.optional() })
      )
      .optional()
      .describe(
        "Your answer to each sampled verdict: do you agree with the judge?"
      ),
    exclusions: z
      .array(
        z.object({
          runId: text,
          category: z.enum(EVALUATION_REPORT_EXCLUSION_CATEGORIES),
          reason: note,
        })
      )
      .optional()
      .describe(
        "Sessions to leave out of every count, such as a flagged session."
      ),
    severities: z
      .array(
        z.object({
          findingId: text,
          severity: z.enum(EVALUATION_REPORT_SEVERITIES),
        })
      )
      .optional()
      .describe(
        "A severity for each finding with none. Only a reviewer sets Critical."
      ),
  })
  .describe(
    "Approving report_review, or what a re-draft applies. IDs are the draft document's runs[].id and findings[].id."
  );

const continueInput = z.object({
  project,
  report,
  step: z
    .enum(EVALUATION_REPORT_STEPS)
    .describe(
      "The step you are answering, as you last read it. A call for another step is refused."
    ),
  action: z
    .enum(EVALUATION_REPORT_ACTIONS)
    .describe(
      "Save planning edits, approve a checkpoint, retry a failed launch, redraft or cancel."
    ),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "The report version you reviewed. A newer version requires a fresh review."
    ),
  expectedPlanningRevision: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "The planning revision returned by get_report. Required for saving edits and approving a saved plan."
    ),
  planning: reportPlanningInputSchema.optional(),
  testAccount: z
    .boolean()
    .optional()
    .describe("Fresh test-account answer when approving saved goals."),
  inventory: inventoryInput.optional(),
  goals: goalsInput.optional(),
  review: reportReviewInputSchema.optional(),
});

const exportInput = z.object({
  project,
  report,
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "A published version's number. Defaults to the newest published version."
    ),
});

export type CreateReportInput = z.infer<typeof createInput>;
export type GetReportInput = z.infer<typeof getInput>;
export type ListReportsInput = z.infer<typeof listInput>;
export type ContinueReportInput = z.infer<typeof continueInput>;
type Scoped<T> = T & { project: SelectedProjectInfo };
export type CreateReportResult = Scoped<{
  server: ResolvedServerInfo;
  report: PlatformReport;
}>;
export type GetReportResult = Scoped<{ report: PlatformReport }>;
export type ListReportsResult = Scoped<{
  reports: PlatformReportSummary[];
  nextCursor?: string;
}>;
export type ContinueReportResult = Scoped<{ report: PlatformReport }>;
export type ExportReportInput = z.infer<typeof exportInput>;
export type ExportReportResult = Scoped<{ pdf: PlatformReportPdf }>;

/** A report's page in the app's Reports tab. */
const reportLink = (report: PlatformReportSummary): PlatformResourceRef => ({
  type: "evaluation_report",
  id: report.reportId,
  projectId: report.projectId,
});

const BETA =
  "In beta: an organization outside the beta is refused, and the error names the feature.";

export const createReportOperation: PlatformOperation<
  CreateReportInput,
  CreateReportResult
> = {
  name: "create_report",
  title: "Start an evaluation report",
  description: `Start an evaluation report on a saved server. The report first searches the web and the product's website for its features (step coverage), then waits at checkpoint 1 (inventory_review) for a person to approve the inventory with continue_report. Returns the report at step coverage; read it with get_report until it reaches inventory_review. Spends: the search runs web searches, page reads and a model call. ${BETA}`,
  readOnly: false,
  risk: "spend",
  permalink: derivePermalinks((result) => [reportLink(result.report)]),
  inputSchema: createInput,
  async execute(input, context) {
    const { client, signal } = context;
    const { project } = await resolveProjectOrThrow(context, input.project);
    const server = await resolveLiveServer(
      client,
      project,
      input.server,
      signal
    );
    const created = await client.createReport(
      {
        projectId: project.id,
        serverId: server.id,
        productName: input.productName,
        website: input.website,
        idempotencyKey: input.idempotencyKey,
      },
      { signal }
    );
    return {
      project: toSelectedProjectInfo(project),
      server: toServerInfo(server),
      report: created,
    };
  },
};

export const getReportOperation: PlatformOperation<
  GetReportInput,
  GetReportResult
> = {
  name: "get_report",
  title: "Get an evaluation report",
  description: `Read one evaluation report: its step and when that step started, what a checkpoint waits on (the inventory at inventory_review; at goals_review, \`proposals\`: the project's goals that cover the inventory's features and drafted personas and goals for the rest, to send back with continue_report; the chosen goals, clients and settings after goals_review), the launch and its last error, each approval with who and when, the drafted versions, and one version's document: the latest, or \`version\`. \`document\` is null until a draft exists. ${BETA}`,
  readOnly: true,
  permalink: derivePermalinks((result) => [reportLink(result.report)]),
  inputSchema: getInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const found = await context.client.getReport(
      { projectId: project.id, reportId: input.report, version: input.version },
      { signal: context.signal }
    );
    return { project: toSelectedProjectInfo(project), report: found };
  },
};

export const listReportsOperation: PlatformOperation<
  ListReportsInput,
  ListReportsResult
> = {
  name: "list_reports",
  title: "List evaluation reports",
  description: `List a project's evaluation reports, newest first, optionally for one server. Each row has the report's step; read one with get_report. ${BETA}`,
  readOnly: true,
  permalink: derivePermalinks((result) => result.reports.map(reportLink)),
  inputSchema: listInput,
  async execute(input, context) {
    const { client, signal } = context;
    const { project } = await resolveProjectOrThrow(context, input.project);
    const server = input.server
      ? await resolveSavedServer(client, project, input.server, signal)
      : undefined;
    const page = await client.listReports(
      {
        projectId: project.id,
        serverId: server?.id,
        limit: input.limit,
        cursor: input.cursor,
        query: input.query,
      },
      { signal }
    );
    return {
      project: toSelectedProjectInfo(project),
      reports: page.items,
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
  },
};

export const continueReportOperation: PlatformOperation<
  ContinueReportInput,
  ContinueReportResult
> = {
  name: "continue_report",
  title: "Continue an evaluation report",
  description: `Answer the step an evaluation report waits at, named as you last read it: a call for any other step is refused, so a repeated call changes nothing. \`approve\` a checkpoint with its edits: inventory_review takes \`inventory\`; goals_review takes \`goals\` (existing goals and get_report's drafts, 1 to 50 in all; clients; sessions per goal; judge model; and the required test-account answer), saves the drafts to the project as goals, saves the judge model and seeding on each chosen goal, and launches the swarm run and the conformance run before it returns; report_review takes \`review\` (the sampled verdicts' answers, exclusions and severities) and publishes. \`retry\` a failed launch at launching. \`redraft\` at report_review or published drafts the next version from the same sessions with a fresh sample; it can carry \`review\` exclusions and severities. \`cancel\` at any step but published stops the report and leaves the runs it started alone. Save non-spending planning edits at inventory_review or goals_review with action save, planning and expectedPlanningRevision. Approve a saved plan with its expectedPlanningRevision and a fresh testAccount answer at goals_review. Returns the report after the change. Spends: approving goals_review launches the runs. ${BETA}`,
  readOnly: false,
  risk: "spend",
  permalink: derivePermalinks((result) => [reportLink(result.report)]),
  inputSchema: continueInput,
  async execute(input, context) {
    checkContinue(input);
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { report, project: _selector, goals, ...answer } = input;
    if (goals && !hasOneClientSelection(goals))
      throw operationInputError(chooseReportClients);
    const updated = await context.client.continueReport(
      {
        projectId: project.id,
        reportId: report,
        ...answer,
        goals: goals && { ...goals, personaIds: goals.personaIds ?? [] },
      },
      { signal: context.signal }
    );
    return { project: toSelectedProjectInfo(project), report: updated };
  },
};

export const exportReportOperation: PlatformOperation<
  ExportReportInput,
  ExportReportResult
> = {
  name: "export_report",
  title: "Export an evaluation report as a PDF",
  description: `Export a published version of an evaluation report as a PDF: the newest published version, or \`version\`. The first export prints the version and stores the file on it; later exports return the same file. Returns a signed link to the PDF and a name to save it as. A draft can't be exported: publish it at report_review first. Printing needs Chromium where the Inspector runs. ${BETA}`,
  readOnly: false,
  // It stores a file once and charges nothing: a published version never
  // changes, so every later export returns the same file.
  risk: "none",
  permalink: derivePermalinks((result) => [
    {
      type: "evaluation_report",
      id: result.pdf.reportId,
      projectId: result.project.id,
    },
  ]),
  inputSchema: exportInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const pdf = await context.client.exportReport(
      { projectId: project.id, reportId: input.report, version: input.version },
      { signal: context.signal }
    );
    return { project: toSelectedProjectInfo(project), pdf };
  },
};

const WHERE_ACTION_APPLIES: Readonly<Record<EvaluationReportAction, string>> = {
  save: "Only inventory_review or goals_review can save planning edits.",
  approve:
    "Only a checkpoint can be approved: inventory_review, goals_review or report_review.",
  retry: "Only a failed launch can be retried, at step launching.",
  redraft: "A report can be re-drafted only at report_review or published.",
  cancel: "A published report can't be cancelled.",
};

type Edit = "inventory" | "goals" | "review";

/** The edit an action at a step carries, and whether it must. */
function editFor(
  input: ContinueReportInput
): { edit: Edit; required: boolean } | undefined {
  if (input.action === "redraft") return { edit: "review", required: false };
  if (input.action !== "approve") return undefined;
  if (
    input.expectedPlanningRevision !== undefined &&
    (input.step === "inventory_review" || input.step === "goals_review")
  )
    return undefined;
  if (input.step === "inventory_review") {
    return { edit: "inventory", required: true };
  }
  if (input.step === "goals_review") return { edit: "goals", required: true };
  return { edit: "review", required: false };
}

/** Refuses what the backend would refuse, before any call. */
function checkContinue(input: ContinueReportInput): void {
  if (!evaluationReportActionAllowed(input.action, input.step)) {
    throw operationInputError(
      `${WHERE_ACTION_APPLIES[input.action]} Read the report with get_report and answer the step it is at.`
    );
  }
  if (input.action === "save") {
    const matching =
      input.planning &&
      (input.step === "inventory_review"
        ? "inventory" in input.planning
        : "goals" in input.planning);
    if (!matching || input.expectedPlanningRevision === undefined)
      throw operationInputError(
        "Send the planning selection for this checkpoint and the revision you read."
      );
  } else if (input.planning !== undefined) {
    throw operationInputError("Send planning edits only with the save action.");
  }
  const planningApproval =
    input.action === "approve" &&
    input.expectedPlanningRevision !== undefined &&
    (input.step === "inventory_review" || input.step === "goals_review");
  if (
    input.expectedPlanningRevision !== undefined &&
    input.action !== "save" &&
    !planningApproval
  )
    throw operationInputError(
      "Send a planning revision only when saving or approving inventory or goals."
    );
  if (
    (input.testAccount !== undefined) !==
    (planningApproval && input.step === "goals_review")
  )
    throw operationInputError(
      "Answer testAccount only when approving a saved goal selection."
    );
  const expected = editFor(input);
  if (input.version !== undefined && expected?.edit !== "review") {
    throw operationInputError(
      "Send a version only when publishing or re-drafting a report."
    );
  }
  for (const edit of ["inventory", "goals", "review"] as const) {
    if (input[edit] !== undefined && edit !== expected?.edit) {
      throw operationInputError(
        `\`${edit}\` doesn't go with ${input.action} at ${input.step}. Leave it out.`
      );
    }
  }
  if (expected?.required && input[expected.edit] === undefined) {
    throw operationInputError(
      `Approving ${input.step} takes \`${expected.edit}\`. Send it with the approval.`
    );
  }
}
