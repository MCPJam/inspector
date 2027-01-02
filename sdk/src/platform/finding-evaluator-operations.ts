import type { FindingResolution } from "./review-client.js";
import { z } from "zod";
import type { EvalBacktestDraft } from "../contract/eval-backtest.js";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
} from "./operation-support.js";
import { derivePermalinks } from "./permalinks.js";

const id = z.string().trim().min(1);
const input = z.strictObject({
  project: id.optional().describe(PROJECT_SELECTOR_DESCRIPTION),
  suiteId: id,
  runId: id.describe("The accepted finding's source Benchmark run."),
  findingId: id,
  decidedAt: z
    .number()
    .int()
    .positive()
    .describe("The exact acceptance timestamp from Review."),
  toolName: id.describe(
    "The tool called twice in a row with identical arguments."
  ),
});

export const proposeFindingEvaluatorOperation: PlatformOperation<
  z.infer<typeof input>,
  {
    projectId: string;
    suiteId: string;
    runId: string;
    draft: EvalBacktestDraft;
  }
> = {
  name: "propose_finding_evaluator",
  title: "Draft a repeated-call check for an accepted finding",
  description:
    "Draft an advisory check from an accepted Benchmark finding with successful back-to-back identical calls. Pass draft to backtest_eval_run. Only a member can save the check or verify a fix in Review.",
  readOnly: true,
  inputSchema: input,
  permalink: derivePermalinks(({ projectId, suiteId, runId }) => [
    {
      type: "eval_run",
      id: runId,
      parent: { type: "eval_suite", id: suiteId },
      projectId,
    },
  ]),
  async execute({ project: selector, ...scope }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    const draft = await context.client.proposeFindingEvaluator(
      { projectId: project.id, ...scope },
      { signal: context.signal }
    );
    return {
      projectId: project.id,
      suiteId: scope.suiteId,
      runId: scope.runId,
      draft,
    };
  },
};

const acceptance = input.omit({ toolName: true }).extend({
  outcomeRunId: id
    .optional()
    .describe(
      "One completed regular run in this Benchmark. Read the linked repeated-call check's recorded advisory results, not proof of a fix."
    ),
});

export const getFindingResolutionOperation: PlatformOperation<
  z.infer<typeof acceptance>,
  FindingResolution
> = {
  name: "get_finding_resolution",
  title: "Check an accepted finding's resolution",
  description:
    "Read the linked evaluator version, current state and latest supporting run for one accepted Benchmark finding. Use the original run and decidedAt from list_review_findings. Optionally pass outcomeRunId for per-iteration advisory outcomes; this does not verify a fix.",
  readOnly: true,
  inputSchema: acceptance,
  permalink: derivePermalinks(
    ({ advisory, supportingRunId }, { suiteId, runId }, { resolvedScope }) => [
      {
        type: "eval_run",
        id: advisory?.runId ?? supportingRunId ?? runId,
        parent: { type: "eval_suite", id: suiteId },
        projectId: resolvedScope?.projectId,
      },
    ]
  ),
  async execute({ project: selector, ...scope }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.getFindingResolution(
      { projectId: project.id, ...scope },
      { signal: context.signal }
    );
  },
};
