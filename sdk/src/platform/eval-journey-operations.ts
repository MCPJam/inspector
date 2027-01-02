import { z } from "zod";
import {
  estimateEvalJourneySchema,
  runEvalJourneySchema,
  adoptEvalJourneySchema,
  hostedSaveEvalJourneySchema,
} from "./eval-journeys.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import type { PlatformOperation } from "./operations.js";
import type { PlatformApiClient } from "./client.js";
import { noPermalink } from "./permalinks.js";

const id = z.string().trim().min(1);
const project = id.describe("Project name or ID.");
const pinScope = z.object({
  project,
  suiteId: id.describe("Benchmark ID from list_eval_suites."),
  caseId: id.describe("Case ID from list_eval_cases."),
});
const listInput = z.object({
  project,
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(8).optional(),
});
const readInput = z.object({ project, revisionId: id });
const saveInput = hostedSaveEvalJourneySchema.safeExtend({ project });
const adoptInput = pinScope.extend(adoptEvalJourneySchema.shape);
const permalink = noPermalink(
  "no-addressable-resource",
  "Open the saved Journey from Evals Preview."
);

type JourneyOperation<
  Schema extends z.ZodType,
  Method extends keyof PlatformApiClient,
> = PlatformOperation<
  z.infer<Schema>,
  PlatformApiClient[Method] extends (...args: never[]) => infer Result
    ? Awaited<Result>
    : never
>;

export const listEvalJourneysOperation = {
  name: "list_eval_journeys",
  title: "List MCPJam Evals Journeys",
  description:
    "List saved Evals Journeys and their current revision IDs in a project with Evals Preview. Follow nextCursor to continue.",
  readOnly: true,
  permalink,
  inputSchema: listInput,
  async execute({ project: selector, cursor, limit }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.listEvalJourneys(
      { projectId: project.id, cursor, limit },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof listInput, "listEvalJourneys">;

export const getEvalJourneyRevisionOperation = {
  name: "get_eval_journey_revision",
  title: "Read MCPJam Evals Journey revision",
  description:
    "Read an exact saved Evals Journey revision and its frozen persona, goal and grading settings. Private inputs are available in Inspector.",
  readOnly: true,
  permalink,
  inputSchema: readInput,
  async execute({ project: selector, revisionId }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.getEvalJourneyRevision(
      { projectId: project.id, revisionId },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof readInput, "getEvalJourneyRevision">;

export const saveEvalJourneyOperation = {
  name: "save_eval_journey",
  title: "Save MCPJam Evals Journey revision",
  description:
    "Save an Evals Journey revision. Confirm the goal and steps with the user. Omit simulation for exact replay or add it after zero or more fixed prompts. Saving consumes no model credits.",
  readOnly: false,
  risk: "none",
  permalink,
  inputSchema: saveInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.saveEvalJourney(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof saveInput, "saveEvalJourney">;

export const getEvalJourneyPinOperation = {
  name: "get_eval_journey_pin",
  title: "Read MCPJam Benchmark case Journey pin",
  description:
    "Get a Benchmark case's current pinned Journey and case revision number before adopting a revision.",
  readOnly: true,
  permalink,
  inputSchema: pinScope,
  async execute({ project: selector, ...scope }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.getEvalJourneyPin(
      { projectId: project.id, ...scope },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof pinScope, "getEvalJourneyPin">;

export const adoptEvalJourneyOperation = {
  name: "adopt_eval_journey",
  title: "Pin MCPJam Evals Journey revision to Benchmark case",
  description:
    "After the user confirms, pin an exact scripted Journey revision to one Benchmark case using its current case revision number and previous pin. This operation consumes no model credits.",
  readOnly: false,
  risk: "none",
  permalink,
  inputSchema: adoptInput,
  async execute({ project: selector, suiteId, caseId, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.adoptEvalJourney(
      { projectId: project.id, suiteId, caseId, body },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof adoptInput, "adoptEvalJourney">;

const estimateInput = estimateEvalJourneySchema.extend({ project });
export const estimateEvalJourneyOperation = {
  name: "estimate_eval_journey",
  title: "Estimate a pinned MCPJam Evals Journey",
  description:
    "Estimate one iteration of a pinned scripted Journey. Review the credit estimate, grading and isolated target with the user before run_eval_journey.",
  readOnly: true,
  permalink,
  inputSchema: estimateInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.estimateEvalJourney(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof estimateInput, "estimateEvalJourney">;

const runInput = runEvalJourneySchema.extend({ project });
export const runEvalJourneyOperation = {
  name: "run_eval_journey",
  title: "Run a pinned MCPJam Evals Journey",
  description:
    "After the user confirms the estimate, run one scripted Journey once. Pass the exact journeyCapability as reviewedCapability and reuse the idempotency key only for retries. Read results with get_eval_run.",
  readOnly: false,
  risk: "spend",
  permalink,
  inputSchema: runInput,
  async execute({ project: selector, ...body }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.runEvalJourney(
      { projectId: project.id, body },
      { signal: context.signal }
    );
  },
} satisfies JourneyOperation<typeof runInput, "runEvalJourney">;
